/**
 * snapss/briefing.js — Plan d'appels : construction + formats (condensé / détaillé)
 *
 * Cœur "organisation de journée" du module snapss : buildPlan() priorise les
 * leads, filtre par créneaux d'appel par métier (SOURCE UNIQUE : src/data/
 * snapss-catalog.js → creneauxAppel) en heure de Paris, et deux formatters
 * produisent le message WhatsApp.
 *
 * L'entrée conversationnelle (routing, questions libres, fiches…) vit dans
 * ./assistant.js. Ce fichier reste de la mécanique pure.
 *
 * ANTI-FAUX-SIGNAUX :
 *  - updated_at est réécrit en bloc par chaque synchro → BANNI de tout tri/label.
 *    Seul created_at (stable) sert de repère temporel.
 *  - La table `prospects` est partagée (autre affilié + leads supprimés) →
 *    toute lecture est restreinte au snapshot d'IDs de la dernière synchro OK.
 *  - Heures de RDV jamais devinées (pas fiables en base → "tes notes CRM").
 *
 * LECTURE PURE : n'écrit jamais dans le CRM Snapss (aucun PATCH/POST).
 */

const { supabase } = require('../../shared/supabase');
const { creneauxAppel, journeeAffichage, creneauxPourLead } = require('../../data/snapss-catalog');

const PARIS_TZ = 'Europe/Paris';
const SYNC_TIMEOUT_MS = 20_000;
const END_OF_DAY_MIN = 23 * 60 + 59; // les créneaux métier bornent le vrai "appelable"
const DETAIL_CAP = 15;  // leads listés max en mode détaillé
const RDV_CAP = 5;      // RDV_PRIS listés max en mode détaillé
const GROUP_CAP = 4;    // groupes de créneaux affichés max en condensé
const PAGE = 1000;      // pagination lecture Supabase

// Priorité d'appel (§3) — du plus chaud au plus froid. RDV_PRIS traité en
// section dédiée (heure non fiable dans l'API → jamais devinée, cf. §5).
const PRIORITY = ['A_CLOSER', 'RDV_PRIS', 'NRP_3', 'NRP_2', 'NRP_1', 'APPELER', 'NOUVEAU'];
// GAGNE / PERDU / NO_SHOW : ignorés (jamais dans le plan).

// Créneaux d'appel par métier — VUES DÉRIVÉES de la SOURCE UNIQUE (snapss-catalog
// → creneauxAppel). Aucune valeur en dur : le plan de l'assistant, la fiche et le
// trieur lisent la même table.
//  - SLOTS_BY_METIER : fenêtres strictes, keyées par metier (minutes depuis minuit).
//  - SLOTS_DEFAULT   : bande "journée" (9h-18h) pour les métiers sans fenêtre stricte
//                      (tatoueur, coach, autre, null) → SLOTS_BY_METIER[m] || SLOTS_DEFAULT.
const SLOTS_BY_METIER = Object.fromEntries(
  Object.entries(creneauxAppel).filter(([, wins]) => Array.isArray(wins)),
);
const SLOTS_DEFAULT = journeeAffichage;

// Ouvertures de créneaux dans la journée (pour annoncer la prochaine fenêtre),
// DÉRIVÉES de la source unique → jamais désynchronisées des vraies fenêtres.
const OPENINGS = buildOpenings();
function buildOpenings() {
  const byMin = new Map(); // minute d'ouverture → set de métiers
  for (const [metier, wins] of Object.entries(SLOTS_BY_METIER)) {
    for (const [start] of wins) {
      if (!byMin.has(start)) byMin.set(start, new Set());
      byMin.get(start).add(metier);
    }
  }
  // Ouverture "journée" (métiers sans fenêtre stricte)
  const jStart = journeeAffichage[0][0];
  if (!byMin.has(jStart)) byMin.set(jStart, new Set());
  byMin.get(jStart).add('journée');
  return [...byMin.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([min, set]) => ({ min, label: [...set].join(', ') }));
}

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

// --------------------------------------------------------------- lecture DB

/** Lecture paginée de `prospects` (la table dépassera 1000 lignes). */
async function fetchProspectRows(select) {
  if (!supabase) throw new Error('Supabase non configuré');
  const out = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('prospects').select(select).range(from, from + PAGE - 1);
    if (error) throw new Error(`Lecture prospects: ${error.message}`);
    out.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

/**
 * Restreint aux leads du closer (snapshot d'IDs de SA dernière synchro OK).
 * MULTI-CLOSER (fail-closed) : snapshot vide → renvoie [] (JAMAIS toute la table
 * partagée). Un closer dont la sync échoue voit RIEN plutôt que les leads des autres.
 * (Avant multi-closer : renvoyait `rows` — comportement changé volontairement, cf. Décision 1.)
 */
function scopeToLive(rows, sync) {
  const ids = sync && sync.ids;
  if (!ids || !ids.size) return []; // pas de périmètre fiable → rien (au lieu de fuiter la table partagée)
  return rows.filter((r) => r.snapss_id && ids.has(r.snapss_id));
}

// ------------------------------------------------------------- plan d'appels

/**
 * Construit le plan d'appels dans la fenêtre [now, until].
 * @param {Date} now
 * @param {Date|null} until - null → fin de journée
 * @param {Array|null} rows - leads déjà chargés (sinon lecture directe)
 * @returns {Promise<object>} plan consommé par formatPlanCondensed/Detail()
 */
async function buildPlan(now, until, rows) {
  const nowMin = parisMinutes(now);
  const untilMin = until ? Math.min(parisMinutes(until), END_OF_DAY_MIN) : END_OF_DAY_MIN;
  const p = parisParts(now);

  const all = rows || await fetchProspectRows('id, snapss_id, nom_entreprise, nom_contact, statut, metier, segment, created_at');
  const prospects = all.filter((x) => PRIORITY.includes(x.statut));

  // RDV pris — section dédiée, heure jamais devinée. Tri created_at desc (stable).
  const rdvAll = prospects
    .filter((x) => x.statut === 'RDV_PRIS')
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

  // Leads à appeler — priorité, puis les plus anciens en base d'abord (rotation équitable)
  const rank = (s) => PRIORITY.indexOf(s);
  const callables = prospects
    .filter((x) => x.statut !== 'RDV_PRIS')
    .sort((a, b) => rank(a.statut) - rank(b.statut)
      || String(a.created_at || '').localeCompare(String(b.created_at || '')));

  // Filtre créneau réel : ne garder que les leads dont un créneau métier
  // chevauche [now, until], et mémoriser ce créneau (clampé) pour le groupage
  const inWindow = [];
  const hotLater = []; // A_CLOSER injoignables dans la fenêtre → jamais silencieux
  for (const lead of callables) {
    // Fenêtres du lead : metier strict, sinon garage-par-nom (18h-20h), sinon bande journée.
    const slots = creneauxPourLead(lead) || SLOTS_DEFAULT;
    const hit = slots
      .map(([s, e]) => [Math.max(s, nowMin), Math.min(e, untilMin)])
      .find(([s, e]) => s < e);
    if (hit) {
      inWindow.push({ ...lead, slotStart: hit[0], slotEnd: hit[1] });
    } else if (lead.statut === 'A_CLOSER') {
      const nextToday = slots.map(([s]) => s).find((s) => s > nowMin);
      hotLater.push({ ...lead, nextLabel: nextToday ? fmtMin(nextToday) : 'demain' });
    }
  }

  return {
    dateLabel: `${p.weekday} ${p.day} ${p.month}`,
    shortDateLabel: `${p.weekday.slice(0, 3)}. ${p.day} ${p.month.slice(0, 4)}.`,
    nowMin, untilMin,
    endOfDay: !until,
    rdv: rdvAll.slice(0, RDV_CAP),
    rdvTotal: rdvAll.length,
    inWindow, hotLater,
    totalCallable: inWindow.length,
    sync: null,      // renseignés par l'assistant
    freshCount: 0,
    freshLabel: '',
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

/** "aujourd'hui 14h30 (restaurant)" / "demain 9h (journée)". Bornes dérivées de la source. */
function nextOpeningLabel(fromMin) {
  const next = OPENINGS.find((o) => o.min > fromMin);
  if (next) return `aujourd'hui ${fmtMin(next.min)} (${next.label})`;
  const first = OPENINGS[0]; // première ouverture du jour (journée à 9h)
  return `demain ${fmtMin(first.min)} (${first.label})`;
}

// ---------------------------------------------------------------- formatage

function trunc(s, n) {
  // séparateurs traînants ("CBS LABELS - ") : bruit visuel des données source
  s = String(s || '').replace(/\s+/g, ' ').trim().replace(/[\s\-–—·|]+$/, '');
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
  return `• ${trunc(lead.nom_entreprise, 40) || 'Sans nom'}${contact ? ` — ${contact}` : ''} — ${label}${hot}`;
}

function syncBanner(sync) {
  if (!sync || sync.ok) return null;
  return sync.reason === 'module'
    ? '⚠️ Synchro CRM indisponible — données de la dernière base connue'
    : '⚠️ Synchro CRM échouée — données de la dernière base connue';
}

function groupEmoji(leads) {
  const metiers = new Set(leads.map((l) => l.metier || 'autre'));
  if (metiers.size === 1) return METIER_EMOJI[[...metiers][0]] || '🏪';
  return '☎️';
}

function shortName(lead, n) {
  return `${trunc(lead.nom_entreprise, n)}${lead.segment === 'Gratuit + carte' ? '💳' : ''}`;
}

/**
 * Format condensé (défaut) : ≤ 10 lignes, scannable sur téléphone.
 * Les 🔥 A_CLOSER sont extraits en tête avec leur deadline de créneau.
 */
function formatPlanCondensed(plan) {
  const untilLabel = plan.endOfDay ? 'ce soir' : fmtMin(plan.untilMin);
  const syncMark = plan.sync ? (plan.sync.ok ? '✅' : '⚠️ sync KO') : '';
  const lines = [`🗓️ ${plan.shortDateLabel} · ${fmtMin(plan.nowMin)} → ${untilLabel} ${syncMark}`.trim()];

  if (plan.freshCount >= 50) {
    lines.push(`📥 Arrivage massif : ${plan.freshCount} leads ${plan.freshLabel} (import/gros ajout) → « nouveaux »`);
  } else if (plan.freshCount > 0) {
    lines.push(`📥 ${plan.freshCount} nouveau${plan.freshCount > 1 ? 'x' : ''} lead${plan.freshCount > 1 ? 's' : ''} ${plan.freshLabel} → « nouveaux »`);
  }

  const hot = plan.inWindow.filter((l) => l.statut === 'A_CLOSER');
  if (hot.length > 0) {
    const names = hot.slice(0, 3).map((l) => `${shortName(l, 22)} <${fmtMin(l.slotEnd)}`);
    lines.push(`🔥 À closer (${hot.length}) : ${names.join(' · ')}${hot.length > 3 ? ` +${hot.length - 3}` : ''}`);
  }
  if (plan.hotLater.length > 0) {
    const names = plan.hotLater.slice(0, 3).map((l) => `${shortName(l, 20)} (${l.nextLabel})`);
    lines.push(`🔥 hors fenêtre : ${names.join(' · ')}${plan.hotLater.length > 3 ? ` +${plan.hotLater.length - 3}` : ''}`);
  }

  if (plan.rdvTotal > 0) lines.push(`📌 ${plan.rdvTotal} RDV pris — heures : tes notes CRM`);

  const rest = plan.inWindow.filter((l) => l.statut !== 'A_CLOSER');
  if (rest.length === 0 && hot.length === 0) {
    lines.push('😴 Aucun lead appelable dans cette fenêtre.');
    lines.push(`⏰ Prochaine fenêtre : ${nextOpeningLabel(plan.endOfDay ? plan.nowMin : plan.untilMin)}`);
    return lines.join('\n');
  }

  const groups = groupBySlot(rest);
  for (const g of groups.slice(0, GROUP_CAP)) {
    const startLabel = g.start <= plan.nowMin ? 'now' : fmtMin(g.start);
    const names = g.leads.slice(0, 3).map((l) => shortName(l, 18));
    const more = g.leads.length > 3 ? ` +${g.leads.length - 3}` : '';
    lines.push(`${groupEmoji(g.leads)} ${startLabel}→${fmtMin(g.end)} · ${g.leads.length} : ${names.join(' · ')}${more}`);
  }
  if (groups.length > GROUP_CAP) {
    const hidden = groups.slice(GROUP_CAP).reduce((n, g) => n + g.leads.length, 0);
    lines.push(`⏳ +${groups.length - GROUP_CAP} créneaux plus tard (${hidden} leads) → « détail »`);
  }

  lines.push(`${plan.totalCallable} appelables · « détail » = liste · « aide » = commandes`);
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

  if (plan.rdvTotal > 0) {
    lines.push('', `📌 *RDV pris* (${plan.rdvTotal}) — heures exactes : tes notes CRM`);
    for (const r of plan.rdv) {
      const contact = displayContact(r);
      lines.push(`• ${trunc(r.nom_entreprise, 40) || 'Sans nom'}${contact ? ` — ${contact}` : ''}`);
    }
    if (plan.rdvTotal > plan.rdv.length) lines.push(`… +${plan.rdvTotal - plan.rdv.length} autres`);
  }

  if (plan.hotLater.length > 0) {
    lines.push('', '🔥 *À closer hors fenêtre* :');
    for (const l of plan.hotLater.slice(0, 5)) lines.push(`• ${l.nom_entreprise} — reprise ${l.nextLabel}`);
  }

  if (plan.inWindow.length === 0) {
    lines.push('', '😴 Aucun lead appelable dans cette fenêtre.',
      `⏰ Prochaine fenêtre : ${nextOpeningLabel(plan.endOfDay ? plan.nowMin : plan.untilMin)}`);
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

/**
 * Tente syncLeads() sans jamais bloquer la réponse, et retourne le snapshot
 * d'IDs "mes leads" de la dernière synchro réussie (même si celle-ci échoue).
 * [MULTI-CLOSER] +param `closer` : sync SOUS SA clé, snapshot lu dans SON bucket.
 * @param {{numero?:string, apiKey?:string}} [closer]
 * @returns {{ ok: boolean, reason?: string, ids: Set<string>|null, at: number }}
 */
async function runSyncSafe(closer) {
  let mod;
  try {
    mod = require('./sync');
  } catch (_) {
    return { ok: false, reason: 'module', ids: null, at: 0 };
  }
  if (typeof mod.syncLeads !== 'function') return { ok: false, reason: 'module', ids: null, at: 0 };
  let ok = true; let reason;
  try {
    await withTimeout(mod.syncLeads(closer), SYNC_TIMEOUT_MS, 'syncLeads');
  } catch (err) {
    console.warn('[SNAPSS] syncLeads KO:', err.message);
    ok = false; reason = 'error';
  }
  const snap = typeof mod.getLiveSnapshot === 'function' ? mod.getLiveSnapshot(closer && closer.numero) : { ids: null, at: 0 };
  return { ok, reason, ids: snap.ids, at: snap.at };
}

module.exports = {
  buildPlan, formatPlanCondensed, formatPlanDetail, detectBriefingRequest,
  runSyncSafe, syncBanner, parisParts, parisMinutes, fmtMin, trunc, displayContact,
  fetchProspectRows, scopeToLive, nextOpeningLabel,
  SLOTS_BY_METIER, SLOTS_DEFAULT, STATUT_LABEL, METIER_EMOJI, PRIORITY, END_OF_DAY_MIN,
};
