/**
 * snapss/briefing.js — Plan d'appels : construction + formats (condensé / détaillé)
 *
 * Cœur "organisation de journée" du module snapss : buildPlan() lit la table
 * `prospects` (Supabase), priorise, filtre par créneaux d'appel réels par métier
 * (CONTEXT.md §11bis) en heure de Paris, et deux formatters produisent le message
 * WhatsApp (condensé par défaut, détaillé sur demande).
 *
 * L'entrée conversationnelle (routing des messages, questions libres, nouveaux
 * leads, fiches…) vit dans ./assistant.js. Ce fichier reste de la mécanique pure.
 *
 * LECTURE PURE : n'écrit jamais dans le CRM Snapss (aucun PATCH/POST).
 */

const { supabase } = require('../../shared/supabase');

const PARIS_TZ = 'Europe/Paris';
const SYNC_TIMEOUT_MS = 20_000;
const END_OF_DAY_MIN = 23 * 60 + 59; // les créneaux métier bornent le vrai "appelable"
const DETAIL_CAP = 15; // leads listés max en mode détaillé
const RDV_CAP = 5;     // RDV_PRIS affichés max (détaillé) / 3 en condensé

// Priorité d'appel (§3) — du plus chaud au plus froid. RDV_PRIS traité en
// section dédiée (heure non fiable dans l'API → jamais devinée, cf. §5).
const PRIORITY = ['A_CLOSER', 'RDV_PRIS', 'NRP_3', 'NRP_2', 'NRP_1', 'APPELER', 'NOUVEAU'];
// GAGNE / PERDU / NO_SHOW : ignorés (jamais dans le plan).

// Créneaux d'appel par métier (§11bis), en minutes depuis minuit, heure de Paris
const SLOTS_BY_METIER = {
  restaurant: [[9 * 60 + 30, 11 * 60], [14 * 60 + 30, 17 * 60 + 30]],
  coiffeur: [[12 * 60 + 30, 14 * 60], [19 * 60, 20 * 60]],
  coach: [[9 * 60, 20 * 60]], // appelable partout (bornes de décence)
};
const SLOTS_DEFAULT = [[9 * 60, 18 * 60]]; // institut, tatoueur, retail, autre, null → journée

const STATUT_LABEL = {
  A_CLOSER: '🔥 à closer',
  RDV_PRIS: '📌 RDV pris',
  NRP_3: 'NRP ×3',
  NRP_2: 'NRP ×2',
  NRP_1: 'NRP ×1',
  APPELER: 'à appeler',
  NOUVEAU: 'nouveau',
};

const METIER_EMOJI = { restaurant: '🍽️', coiffeur: '✂️', coach: '🧘', institut: '💆', retail: '🏪', tatoueur: '🖋️' };

// ---------------------------------------------------------------- heure Paris

function parisParts(date) {
  const parts = new Intl.DateTimeFormat('fr-FR', {
    timeZone: PARIS_TZ, hour12: false,
    weekday: 'long', day: 'numeric', month: 'long',
    hour: '2-digit', minute: '2-digit',
  }).formatToParts(date);
  const get = (t) => (parts.find((p) => p.type === t) || {}).value;
  return {
    weekday: get('weekday'), day: get('day'), month: get('month'),
    hour: parseInt(get('hour'), 10), minute: parseInt(get('minute'), 10),
  };
}

function parisMinutes(date) {
  const p = parisParts(date);
  return p.hour * 60 + p.minute;
}

function fmtMin(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, '0')}`;
}

// Promise.race contre une horloge (échec de synchro ≠ réponse bloquée)
function withTimeout(promise, ms, label) {
  let id;
  const t = new Promise((_, reject) => {
    id = setTimeout(() => reject(new Error(`Timeout ${label} après ${ms}ms`)), ms);
  });
  return Promise.race([promise, t]).finally(() => clearTimeout(id));
}

// ------------------------------------------------------- détection fenêtre

const RE_UNTIL = /jusqu'?\s*[aà]\s*(\d{1,2})\s*h(?:\s*(\d{2}))?/i;

/**
 * Détecte une demande de plan avec fenêtre de temps (déclencheurs "rapides",
 * sans LLM). Strict : message entier uniquement, ne doit jamais avaler un
 * message destiné au pipeline immo ni une réponse de flow ("oui"/"non"/numéro).
 * @returns {null | { untilMin: number|null, durationMin: number|null }}
 */
function detectBriefingRequest(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text || text.length > 80) return null; // les demandes d'orga sont courtes

  const um = text.match(RE_UNTIL); // "jusqu'à 19h" / "jusqu'a 19h30", n'importe où
  const untilMin = um ? parseInt(um[1], 10) * 60 + parseInt(um[2] || '0', 10) : null;
  const rest = um ? text.slice(0, um.index) + text.slice(um.index + um[0].length) : text;
  const restClean = rest.replace(/[?!.,]+/g, ' ').replace(/\s+/g, ' ').trim();

  // "brief" / "briefing (du matin|jour)" / "matin" — journée entière
  if (/^(?:brief(?:ing)?(?:\s+(?:du\s+)?(?:matin|jour))?|matin)$/i.test(restClean)) {
    return { untilMin, durationMin: null };
  }
  // "jusqu'à 19h" seul dans le message
  if (um && restClean === '') return { untilMin, durationMin: null };

  // "je fais quoi" / "j'ai un trou" — seuls ou suivis de mots de temps uniquement
  const jfq = restClean.match(/^(?:je\s+fais\s+quoi|j'?ai\s+un\s+trou)\b\s*(.*)$/i);
  if (jfq) {
    const tail = jfq[1].trim();
    const dm = tail.match(/^de\s+(\d{1,2})\s*h(?:\s*(\d{2}))?$/i); // "j'ai un trou de 2h"
    if (dm) return { untilMin: null, durationMin: parseInt(dm[1], 10) * 60 + parseInt(dm[2] || '0', 10) };
    const okTail = tail === ''
      || /^(?:l[aà]|maintenant|ce\s+matin|cet(?:te)?\s+aprem\w*|aujourd'?hui)$/i.test(tail);
    if (okTail) return { untilMin, durationMin: null };
    return null; // "je fais quoi pour le dossier Martin" → pipeline immo
  }

  // "j'ai 2h" / "j'ai 1h30 devant moi" / "2 heures"
  const d1 = restClean.match(/^j'?ai\s+(\d{1,2})\s*h(?:eures?)?(?:\s*(\d{2}))?\s*(?:devant\s+moi|de\s+libre|de\s+dispo\w*|de\s+trou)?$/i);
  if (d1) return { untilMin: null, durationMin: parseInt(d1[1], 10) * 60 + parseInt(d1[2] || '0', 10) };
  const d2 = restClean.match(/^(\d{1,2})\s*heures?$/i);
  if (d2) return { untilMin: null, durationMin: parseInt(d2[1], 10) * 60 };

  return null;
}

// ------------------------------------------------------------- plan d'appels

/**
 * Construit le plan d'appels dans la fenêtre [now, until].
 * @param {Date} now
 * @param {Date|null} until - null → fin de journée
 * @returns {Promise<object>} plan consommé par formatPlanCondensed/Detail()
 */
async function buildPlan(now, until) {
  if (!supabase) throw new Error('Supabase non configuré');
  const nowMin = parisMinutes(now);
  const untilMin = until ? Math.min(parisMinutes(until), END_OF_DAY_MIN) : END_OF_DAY_MIN;
  const p = parisParts(now);

  const { data, error } = await supabase
    .from('prospects')
    .select('id, nom_entreprise, nom_contact, statut, metier, segment, updated_at')
    .in('statut', PRIORITY)
    .limit(1000);
  if (error) throw new Error(`Lecture prospects: ${error.message}`);
  const prospects = data || [];

  // RDV pris — section dédiée, heure jamais devinée (pas fiable dans l'API, §5)
  const rdvAll = prospects
    .filter((x) => x.statut === 'RDV_PRIS')
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));

  // Leads à appeler — tri priorité puis "pas touché depuis le plus longtemps"
  const rank = (s) => PRIORITY.indexOf(s);
  const callables = prospects
    .filter((x) => x.statut !== 'RDV_PRIS')
    .sort((a, b) => rank(a.statut) - rank(b.statut)
      || String(a.updated_at || '').localeCompare(String(b.updated_at || '')));

  // Filtre créneau réel : ne garder que les leads dont un créneau métier
  // chevauche [now, until], et mémoriser ce créneau (clampé) pour le groupage
  const inWindow = [];
  for (const lead of callables) {
    const slots = SLOTS_BY_METIER[lead.metier] || SLOTS_DEFAULT;
    const hit = slots
      .map(([s, e]) => [Math.max(s, nowMin), Math.min(e, untilMin)])
      .find(([s, e]) => s < e);
    if (hit) inWindow.push({ ...lead, slotStart: hit[0], slotEnd: hit[1] });
  }

  return {
    dateLabel: `${p.weekday} ${p.day} ${p.month}`,
    shortDateLabel: `${p.weekday.slice(0, 3)}. ${p.day} ${p.month.slice(0, 4)}.`,
    nowMin, untilMin,
    endOfDay: !until,
    rdv: rdvAll.slice(0, RDV_CAP),
    rdvTotal: rdvAll.length,
    inWindow,
    totalCallable: inWindow.length,
    sync: null, // renseigné par l'assistant
  };
}

// Groupe une liste de leads par créneau clampé, ordre chrono puis fin la plus proche
function groupBySlot(leads) {
  const groups = new Map();
  for (const lead of leads) {
    const key = `${lead.slotStart}|${lead.slotEnd}`;
    if (!groups.has(key)) groups.set(key, { start: lead.slotStart, end: lead.slotEnd, leads: [] });
    groups.get(key).leads.push(lead);
  }
  return [...groups.values()].sort((a, b) => a.start - b.start || a.end - b.end);
}

// ---------------------------------------------------------------- formatage

function trunc(s, n) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

function displayContact(lead) {
  const contact = String(lead.nom_contact || '').trim();
  if (!contact || contact.toLowerCase() === String(lead.nom_entreprise || '').trim().toLowerCase()) return '';
  return contact;
}

function leadLine(lead) {
  const contact = displayContact(lead);
  const label = STATUT_LABEL[lead.statut] || lead.statut;
  const hot = lead.segment === 'Gratuit + carte' ? ' 💳' : ''; // CB déjà ajoutée = haute intention
  return `• ${lead.nom_entreprise || 'Sans nom'}${contact ? ` — ${contact}` : ''} — ${label}${hot}`;
}

function syncBanner(sync) {
  if (!sync || sync.ok) return null;
  return sync.reason === 'module'
    ? '⚠️ Synchro CRM indisponible — données de la dernière base connue'
    : '⚠️ Synchro CRM échouée — données de la dernière base connue';
}

function groupEmoji(leads) {
  const metiers = new Set(leads.map((l) => l.metier || 'autre'));
  if (metiers.size === 1) return METIER_EMOJI[[...metiers][0]] || '☎️';
  return '☎️';
}

/**
 * Format condensé (défaut) : ≤ 9 lignes, scannable sur téléphone.
 * Les 🔥 A_CLOSER sont extraits en tête avec leur deadline de créneau.
 */
function formatPlanCondensed(plan) {
  const untilLabel = plan.endOfDay ? 'FDJ' : fmtMin(plan.untilMin);
  const syncMark = plan.sync ? (plan.sync.ok ? '✅' : '⚠️ sync KO') : '';
  const lines = [`🗓️ ${plan.shortDateLabel} · ${fmtMin(plan.nowMin)}→${untilLabel} ${syncMark}`.trim()];

  const hot = plan.inWindow.filter((l) => l.statut === 'A_CLOSER');
  if (hot.length > 0) {
    const names = hot.slice(0, 4)
      .map((l) => `${trunc(l.nom_entreprise, 22)}${l.segment === 'Gratuit + carte' ? '💳' : ''} <${fmtMin(l.slotEnd)}`);
    lines.push(`🔥 À closer (${hot.length}) : ${names.join(' · ')}${hot.length > 4 ? ` +${hot.length - 4}` : ''}`);
  }

  if (plan.rdvTotal > 0) {
    const names = plan.rdv.slice(0, 3).map((r) => trunc(r.nom_entreprise, 18));
    lines.push(`📌 RDV ×${plan.rdvTotal} (h.→tes notes) réc. : ${names.join(' · ')}`);
  }

  const rest = plan.inWindow.filter((l) => l.statut !== 'A_CLOSER');
  if (rest.length === 0 && hot.length === 0) {
    lines.push('😴 Aucun créneau d\'appel dans cette fenêtre. Prochaine : demain 9h (9h30 restos).');
    return lines.join('\n');
  }
  for (const g of groupBySlot(rest)) {
    const startLabel = g.start <= plan.nowMin ? 'now' : fmtMin(g.start);
    const names = g.leads.slice(0, 3)
      .map((l) => `${trunc(l.nom_entreprise, 20)}${l.segment === 'Gratuit + carte' ? '💳' : ''}`);
    const more = g.leads.length > 3 ? ` +${g.leads.length - 3}` : '';
    lines.push(`${groupEmoji(g.leads)} ${startLabel}→${fmtMin(g.end)} (${g.leads.length}) : ${names.join(' · ')}${more}`);
  }

  lines.push(`Σ ${plan.totalCallable} appelables · « détail » = liste · « nouveaux » = arrivées`);
  return lines.join('\n');
}

/**
 * Format détaillé : liste longue groupée par créneau (cap DETAIL_CAP leads).
 */
function formatPlanDetail(plan) {
  const untilLabel = plan.endOfDay ? 'fin de journée' : fmtMin(plan.untilMin);
  const lines = [`🗓️ *Plan d'appels* — ${plan.dateLabel} · ${fmtMin(plan.nowMin)} → ${untilLabel}`];
  const banner = syncBanner(plan.sync);
  if (banner) lines.push(banner);

  if (plan.rdv.length > 0) {
    lines.push('', `📌 *RDV pris* — heure exacte : tes notes CRM (${plan.rdv.length} récents sur ${plan.rdvTotal})`);
    for (const r of plan.rdv) {
      const contact = displayContact(r);
      lines.push(`• ${r.nom_entreprise || 'Sans nom'}${contact ? ` — ${contact}` : ''}`);
    }
  }

  if (plan.inWindow.length === 0) {
    lines.push('', 'Aucun créneau d\'appel ne tombe dans cette fenêtre 😴',
      'Prochaine fenêtre : demain 9h (journée) / 9h30 (restaurants).');
    return lines.join('\n');
  }

  const listed = plan.inWindow.slice(0, DETAIL_CAP);
  for (const g of groupBySlot(listed)) {
    const startLabel = g.start <= plan.nowMin ? 'Maintenant' : fmtMin(g.start);
    lines.push('', `⏰ *${startLabel} → ${fmtMin(g.end)}*`);
    for (const lead of g.leads) lines.push(leadLine(lead));
  }

  const restCount = plan.totalCallable - listed.length;
  if (restCount > 0) lines.push('', `➕ ${restCount} autres appelables dans ta fenêtre.`);
  return lines.join('\n');
}

// ------------------------------------------------------------------ synchro

/** Tente syncLeads() (./sync, module d'Arthur) sans jamais bloquer la réponse. */
async function runSyncSafe() {
  let syncLeads;
  try {
    ({ syncLeads } = require('./sync'));
  } catch (_) {
    return { ok: false, reason: 'module' };
  }
  if (typeof syncLeads !== 'function') return { ok: false, reason: 'module' };
  try {
    await withTimeout(syncLeads(), SYNC_TIMEOUT_MS, 'syncLeads');
    return { ok: true };
  } catch (err) {
    console.warn('[SNAPSS] syncLeads KO:', err.message);
    return { ok: false, reason: 'error' };
  }
}

module.exports = {
  buildPlan, formatPlanCondensed, formatPlanDetail, detectBriefingRequest,
  runSyncSafe, syncBanner, parisParts, parisMinutes, fmtMin, trunc, displayContact,
  SLOTS_BY_METIER, SLOTS_DEFAULT, STATUT_LABEL, METIER_EMOJI, PRIORITY, END_OF_DAY_MIN,
};
