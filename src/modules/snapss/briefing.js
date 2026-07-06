/**
 * snapss/briefing.js — Briefing matinal + organisation de journée (plan d'appels)
 *
 * Arthur écrit à ImmOS en texte ("brief", "je fais quoi jusqu'à 19h", "j'ai 2h")
 * → plan d'appels priorisé construit depuis la table `prospects` (Supabase),
 * filtré par créneaux d'appel réels par métier (CONTEXT.md §11bis), formaté WhatsApp.
 *
 * LECTURE PURE : n'écrit jamais dans le CRM Snapss (aucun PATCH/POST).
 * Synchro : syncLeads() (./sync) est tenté avant chaque brief ; s'il échoue ou
 * si le module est absent, le brief est généré sur les données en base et
 * l'échec est signalé dans le message.
 *
 * Branché depuis whatsapp/routes.js (routing texte, session idle uniquement)
 * via tryHandleBriefingRequest(from, text).
 */

const { supabase } = require('../../shared/supabase');

const PARIS_TZ = 'Europe/Paris';
const SYNC_TIMEOUT_MS = 20_000;
const END_OF_DAY_MIN = 23 * 60 + 59; // les créneaux métier bornent le vrai "appelable"
const CALL_LIST_CAP = 15; // leads à appeler max dans le message (lisibilité WhatsApp)
const RDV_CAP = 5;        // RDV_PRIS affichés max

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
  NRP_3: 'NRP ×3',
  NRP_2: 'NRP ×2',
  NRP_1: 'NRP ×1',
  APPELER: 'à appeler',
  NOUVEAU: 'nouveau',
};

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

// Promise.race contre une horloge (échec de synchro ≠ brief bloqué)
function withTimeout(promise, ms, label) {
  let id;
  const t = new Promise((_, reject) => {
    id = setTimeout(() => reject(new Error(`Timeout ${label} après ${ms}ms`)), ms);
  });
  return Promise.race([promise, t]).finally(() => clearTimeout(id));
}

// ------------------------------------------------------- détection texte (3b)

const RE_UNTIL = /jusqu'?\s*[aà]\s*(\d{1,2})\s*h(?:\s*(\d{2}))?/i;

/**
 * Détecte une demande d'organisation de journée.
 * Volontairement strict (message entier) : ne doit JAMAIS avaler un message
 * destiné au pipeline immo ("je fais quoi pour le dossier X" → null).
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
 * @returns {Promise<object>} plan consommé par formatBriefing()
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

  const listed = inWindow.slice(0, CALL_LIST_CAP);

  // Groupage par créneau horaire (clé = intervalle clampé), ordre chronologique
  const groups = new Map();
  for (const lead of listed) {
    const key = `${lead.slotStart}|${lead.slotEnd}`;
    if (!groups.has(key)) {
      groups.set(key, { start: lead.slotStart, end: lead.slotEnd, leads: [] });
    }
    groups.get(key).leads.push(lead);
  }

  return {
    dateLabel: `${p.weekday} ${p.day} ${p.month}`,
    nowMin, untilMin,
    endOfDay: !until,
    rdv: rdvAll.slice(0, RDV_CAP),
    rdvTotal: rdvAll.length,
    // Ordre chronologique ; à départ égal, la fenêtre qui ferme le plus tôt d'abord
    slots: [...groups.values()].sort((a, b) => a.start - b.start || a.end - b.end),
    totalCallable: inWindow.length,
    listedCount: listed.length,
    sync: null, // renseigné par tryHandleBriefingRequest
  };
}

// ---------------------------------------------------------------- formatage

function leadLine(lead) {
  let contact = (lead.nom_contact || '').trim();
  if (contact.toLowerCase() === String(lead.nom_entreprise || '').trim().toLowerCase()) contact = '';
  const label = STATUT_LABEL[lead.statut] || lead.statut;
  const hot = lead.segment === 'Gratuit + carte' ? ' 💳' : ''; // CB déjà ajoutée = haute intention
  return `• ${lead.nom_entreprise || 'Sans nom'}${contact ? ` — ${contact}` : ''} — ${label}${hot}`;
}

/**
 * Formate le plan en message WhatsApp lisible, groupé par créneau horaire.
 * @param {object} plan - retour de buildPlan()
 * @returns {string}
 */
function formatBriefing(plan) {
  const untilLabel = plan.endOfDay ? 'fin de journée' : fmtMin(plan.untilMin);
  const lines = [`🗓️ *Plan d'appels* — ${plan.dateLabel} · ${fmtMin(plan.nowMin)} → ${untilLabel}`];

  if (plan.sync && !plan.sync.ok) {
    lines.push(plan.sync.reason === 'module'
      ? '⚠️ Synchro CRM indisponible — plan basé sur la dernière base connue'
      : '⚠️ Synchro CRM échouée — plan basé sur la dernière base connue');
  }

  if (plan.rdv.length > 0) {
    lines.push('', `📌 *RDV pris* — heure exacte : tes notes CRM (${plan.rdv.length} récents sur ${plan.rdvTotal})`);
    for (const r of plan.rdv) {
      let contact = (r.nom_contact || '').trim();
      if (contact.toLowerCase() === String(r.nom_entreprise || '').trim().toLowerCase()) contact = '';
      lines.push(`• ${r.nom_entreprise || 'Sans nom'}${contact ? ` — ${contact}` : ''}`);
    }
  }

  if (plan.slots.length === 0) {
    lines.push('', 'Aucun créneau d\'appel ne tombe dans cette fenêtre 😴',
      'Prochaine fenêtre : demain 9h (journée) / 9h30 (restaurants).');
    return lines.join('\n');
  }

  for (const g of plan.slots) {
    const startLabel = g.start <= plan.nowMin ? 'Maintenant' : fmtMin(g.start);
    lines.push('', `⏰ *${startLabel} → ${fmtMin(g.end)}*`);
    for (const lead of g.leads) lines.push(leadLine(lead));
  }

  const rest = plan.totalCallable - plan.listedCount;
  if (rest > 0) lines.push('', `➕ ${rest} autres appelables dans ta fenêtre — redemande "brief" quand t'as fini.`);

  return lines.join('\n');
}

// ------------------------------------------------------------------ synchro

/** Tente syncLeads() (./sync) sans jamais bloquer le brief. */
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
    console.warn('[BRIEFING] syncLeads KO:', err.message);
    return { ok: false, reason: 'error' };
  }
}

// ------------------------------------------------------------------- entrée

/**
 * Point d'entrée appelé par whatsapp/routes.js sur chaque texte en session idle.
 * @returns {Promise<boolean>} true si le message était une demande de briefing
 * (réponse envoyée), false → le caller continue le pipeline normal.
 */
async function tryHandleBriefingRequest(from, text) {
  const det = detectBriefingRequest(text);
  if (!det) return false;

  const { sendTextMessage } = require('../whatsapp/client');
  const now = new Date();
  const nowMin = parisMinutes(now);

  // Résolution de la fenêtre → Date `until` (null = fin de journée)
  let until = null;
  if (det.untilMin != null) {
    if (det.untilMin <= nowMin) {
      await sendTextMessage(from,
        `Il est déjà ${fmtMin(nowMin)} — ta fenêtre est passée. Dis "brief" pour la fin de journée.`,
      ).catch(() => {});
      return true;
    }
    until = new Date(now.getTime() + (det.untilMin - nowMin) * 60000);
  } else if (det.durationMin != null) {
    if (det.durationMin <= 0) return false;
    until = new Date(now.getTime() + Math.min(det.durationMin, END_OF_DAY_MIN - nowMin) * 60000);
  }

  console.log(`[BRIEFING] demande de ${from} — fenêtre ${fmtMin(nowMin)} → ${until ? fmtMin(parisMinutes(until)) : 'fin de journée'}`);
  await sendTextMessage(from, '🔄 Je synchronise le CRM et je te prépare le plan…').catch(() => {});

  try {
    const sync = await runSyncSafe();
    const plan = await buildPlan(now, until);
    plan.sync = sync;
    await sendTextMessage(from, formatBriefing(plan));
  } catch (err) {
    console.error('[BRIEFING] échec génération:', err.message);
    await sendTextMessage(from,
      '❌ Impossible de générer le plan (base injoignable). Réessaie dans 2 minutes.',
    ).catch(() => {});
  }
  return true;
}

module.exports = { buildPlan, formatBriefing, detectBriefingRequest, tryHandleBriefingRequest };
