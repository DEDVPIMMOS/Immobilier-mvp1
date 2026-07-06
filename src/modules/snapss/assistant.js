/**
 * snapss/assistant.js — Assistant personnel CRM de Joachim (closing SNAPSS)
 *
 * Entrée unique du module côté WhatsApp : tryHandleSnapssMessage(from, text).
 * Comprend les demandes en langage naturel (routeur regex rapide, puis LLM 8b),
 * mais TOUTES les données des réponses sont calculées en JS sur la base fraîche
 * (synchro tentée avant chaque réponse) — le LLM ne produit jamais un chiffre.
 * Zéro faux signal :
 *   - "nouveaux leads" = created_at uniquement (updated_at est réécrit en bloc
 *     par la synchro → inutilisable pour détecter un changement réel)
 *   - heures de RDV jamais devinées (non fiables en base)
 *   - synchro KO ou indisponible → bandeau ⚠️ explicite dans la réponse
 *
 * Intents : plan (condensé/détail) · nouveaux · stats · fiche · libre (70b ancré).
 * Tout message non-snapss retourne false → pipeline immo intact.
 */

const { supabase } = require('../../shared/supabase');
const { callGroq, extractContent, MODEL_8B } = require('../../shared/groq-client');
const {
  buildPlan, formatPlanCondensed, formatPlanDetail, detectBriefingRequest,
  runSyncSafe, syncBanner, parisParts, parisMinutes, fmtMin, trunc, displayContact,
  SLOTS_BY_METIER, SLOTS_DEFAULT, STATUT_LABEL, METIER_EMOJI, END_OF_DAY_MIN,
} = require('./briefing');

const ALL_STATUTS = ['A_CLOSER', 'RDV_PRIS', 'NRP_3', 'NRP_2', 'NRP_1', 'APPELER', 'NOUVEAU', 'GAGNE', 'PERDU', 'NO_SHOW'];

// Le "state of mind" du métier — injecté dans le LLM pour les questions libres
const WORK_RULES = `CONTEXTE MÉTIER : Joachim est closer pour SNAPSS (cartes de fidélité digitales vendues à des commerces : restaurants, coiffeurs, instituts, retail…). Son boss ajoute des leads dans le CRM par vagues 2-3×/jour. Pipeline : NOUVEAU → APPELER → NRP_1/2/3 (pas de réponse, à relancer) → RDV_PRIS (démo calée, heure notée dans ses notes CRM, PAS en base) → A_CLOSER (chaud, priorité absolue) → GAGNE / PERDU / NO_SHOW. Segment "Gratuit + carte" = CB déjà renseignée = haute intention (💳). Créneaux d'appel réels : restaurants 9h30-11h et 14h30-17h30, coiffeurs 12h30-14h et 19h-20h, coachs larges 9h-20h, autres métiers 9h-18h.`;

// ------------------------------------------------------------------ routage

// Porte d'entrée : vocabulaire snapss/closing. Un message immo classique ne la
// franchit pas → zéro latence ajoutée et zéro risque sur le pipeline immo.
const RE_GATE = /\b(leads?|prospects?|crm|closing|closer|pipeline|snapss|boss|patron|appels?|organis\w+)\b/i;

/** Routage instantané par regex (message entier) — pas de LLM. */
function quickIntent(raw) {
  const det = detectBriefingRequest(raw);
  if (det) return { intent: 'plan', untilMin: det.untilMin, durationMin: det.durationMin, detail: false };
  const t = String(raw || '').trim();
  if (/^d[ée]tails?[\s?!.]*$/i.test(t)) return { intent: 'plan', detail: true, useLastWindow: true };
  if (/^(?:nouveaux?|du\s+nouveau|quoi\s+de\s+neuf)[\s?!.]*$/i.test(t)) return { intent: 'nouveaux', periode: null };
  if (/^(?:stats?|pipeline)[\s?!.]*$/i.test(t)) return { intent: 'stats' };
  const m = t.match(/^(?:cherche|fiche|statut)\s+(.{2,60})$/i);
  if (m) return { intent: 'fiche', cible: m[1].trim() };
  // Filets déterministes pour les questions fréquentes — fonctionnent même LLM down
  if (/\b(?:boss|patron)\b/i.test(t) && /\b(?:r?ajout|mis|rentr)\w*/i.test(t) && /\bleads?\b/i.test(t)) {
    return { intent: 'nouveaux', periode: /aujourd/i.test(t) ? 'aujourdhui' : null };
  }
  if (/^organise\b.*\b(?:journ[ée]e|aprem\w*|matin[ée]?e?|jour)\b/i.test(t) && t.length <= 80) {
    const uh = t.match(/jusqu'?\s*[aà]\s*(\d{1,2})\s*h(?:\s*(\d{2}))?/i);
    const untilMin = uh ? parseInt(uh[1], 10) * 60 + parseInt(uh[2] || '0', 10) : null;
    return { intent: 'plan', untilMin, durationMin: null, detail: false };
  }
  if (/^o[uù]\s+j'?en\s+suis[\s?!.]*$/i.test(t)) return { intent: 'stats' };
  return null;
}

const ROUTER_SYSTEM = `Tu routes les messages WhatsApp de Joachim, closer SNAPSS (il vend des cartes de fidélité digitales à des commerces : restaurants, coiffeurs, instituts…). Son CRM contient des "leads" (commerces à démarcher), ajoutés par son boss. Joachim pose AUSSI des questions immobilières (acquéreurs, biens, adresses, visites, dossiers, vendeurs) qui ne concernent PAS ce CRM.
Réponds UNIQUEMENT en JSON : {"intent":"plan|nouveaux|stats|fiche|libre|immo","jusqua":"19h"|null,"duree_min":120|null,"periode":"aujourdhui"|"hier"|"semaine"|null,"cible":"nom du commerce"|null}
- "plan" : veut organiser son temps d'appel ("organise mon aprem", "qui j'appelle", "plan d'appels")
- "nouveaux" : demande si de nouveaux leads sont arrivés / si son boss en a ajouté
- "stats" : état global de son pipeline ("où j'en suis", "combien de leads en cours")
- "fiche" : question sur UN commerce précis → cible = son nom
- "libre" : autre question sur ses leads / son closing SNAPSS
- "immo" : question immobilière ou hors sujet (acquéreur, bien, adresse, visite, dossier, vendeur, météo…)
Exemples : "mon boss m'a rajouté des leads ?"→{"intent":"nouveaux","periode":null,…} · "on en est où sur les coiffeurs ?"→{"intent":"libre",…} · "le lead de la rue de Rivoli est chaud"→{"intent":"immo",…} · "c'est quoi le tel de Yellow pizza"→{"intent":"fiche","cible":"Yellow pizza",…}
Au moindre doute → "immo".`;

function parseHourToken(s) {
  const m = String(s || '').match(/(\d{1,2})\s*h(?:\s*(\d{2}))?/i);
  return m ? parseInt(m[1], 10) * 60 + parseInt(m[2] || '0', 10) : null;
}

/** Routeur LLM 8b — uniquement si la porte lexicale a matché. Échec → null. */
async function classifyByLLM(text) {
  try {
    const data = await callGroq(
      [{ role: 'system', content: ROUTER_SYSTEM }, { role: 'user', content: String(text).slice(0, 500) }],
      { model: MODEL_8B, temperature: 0.1, max_tokens: 120, json: true, module: 'snapss-router' },
    );
    const parsed = JSON.parse(extractContent(data));
    if (!['plan', 'nouveaux', 'stats', 'fiche', 'libre'].includes(parsed.intent)) return null;
    return {
      intent: parsed.intent,
      untilMin: parseHourToken(parsed.jusqua),
      durationMin: Number.isFinite(parsed.duree_min) ? parsed.duree_min : null,
      periode: ['aujourdhui', 'hier', 'semaine'].includes(parsed.periode) ? parsed.periode : null,
      cible: typeof parsed.cible === 'string' && parsed.cible.trim() ? parsed.cible.trim() : null,
      detail: false,
    };
  } catch (err) {
    console.warn('[SNAPSS-ASSISTANT] routeur LLM KO → pipeline immo:', err.message);
    return null;
  }
}

/** Décision de routage pure (testable, n'envoie rien). null → pas pour nous. */
async function classifySnapss(text) {
  const quick = quickIntent(text);
  if (quick) return quick;
  if (!text || text.length > 300 || !RE_GATE.test(text)) return null;
  return await classifyByLLM(text);
}

// ------------------------------------------------------------- data helpers

async function fetchAllProspects() {
  const { data, error } = await supabase
    .from('prospects')
    .select('id, nom_entreprise, nom_contact, telephone, statut, metier, segment, frustrations, created_at, updated_at')
    .in('statut', ALL_STATUTS)
    .limit(1000);
  if (error) throw new Error(`Lecture prospects: ${error.message}`);
  return data || [];
}

/** "17h28" (aujourd'hui) / "hier 17h28" / "sam. 4 juillet 17h28" — heure Paris. */
function fmtParisWhen(date, now) {
  const d = parisParts(date);
  const n = parisParts(now);
  const hm = fmtMin(d.hour * 60 + d.minute);
  if (d.day === n.day && d.month === n.month) return hm;
  const y = parisParts(new Date(now.getTime() - 864e5));
  if (d.day === y.day && d.month === y.month) return `hier ${hm}`;
  return `${d.weekday.slice(0, 3)}. ${d.day} ${d.month} ${hm}`;
}

const WEEKDAY_IDX = { lundi: 0, mardi: 1, mercredi: 2, jeudi: 3, vendredi: 4, samedi: 5, dimanche: 6 };

/** Point de référence pour "nouveaux depuis…" — minuit Paris par défaut. */
function sinceFromPeriode(periode, session, now) {
  const today0 = new Date(now.getTime() - parisMinutes(now) * 60000);
  if (periode === 'aujourdhui') return { since: today0, label: "aujourd'hui" };
  if (periode === 'hier') return { since: new Date(today0.getTime() - 864e5), label: 'depuis hier' };
  if (periode === 'semaine') {
    const idx = WEEKDAY_IDX[parisParts(now).weekday] || 0;
    return { since: new Date(today0.getTime() - idx * 864e5), label: 'cette semaine' };
  }
  const last = session && session.snapssLastCheck ? new Date(session.snapssLastCheck) : null;
  if (last && !isNaN(last) && last < now) {
    return { since: last, label: `depuis ton dernier point (${fmtParisWhen(last, now)})` };
  }
  return { since: today0, label: "aujourd'hui" };
}

function lastArrival(prospects, now) {
  let maxIso = null;
  for (const p of prospects) if (p.created_at && (!maxIso || p.created_at > maxIso)) maxIso = p.created_at;
  if (!maxIso) return null;
  const maxTs = new Date(maxIso).getTime();
  const batch = prospects.filter((p) => p.created_at && maxTs - new Date(p.created_at).getTime() < 90_000);
  return { when: fmtParisWhen(new Date(maxIso), now), count: batch.length };
}

function countBy(arr, key) {
  const out = {};
  for (const x of arr) { const k = x[key] || 'null'; out[k] = (out[k] || 0) + 1; }
  return out;
}

// ---------------------------------------------------------------- résolveurs

async function resolvePlan(it, session, now, sync) {
  let until = null;
  const nowMin = parisMinutes(now);
  let untilMin = it.untilMin;
  if (it.useLastWindow && session && session.snapssWindow && Number.isFinite(session.snapssWindow.untilMin)) {
    untilMin = session.snapssWindow.untilMin > nowMin ? session.snapssWindow.untilMin : null;
  }
  if (untilMin != null) {
    if (untilMin <= nowMin) {
      return `Il est déjà ${fmtMin(nowMin)} — cette fenêtre est passée. « brief » pour la fin de journée.`;
    }
    until = new Date(now.getTime() + (untilMin - nowMin) * 60000);
  } else if (it.durationMin != null && it.durationMin > 0) {
    until = new Date(now.getTime() + Math.min(it.durationMin, END_OF_DAY_MIN - nowMin) * 60000);
  }
  const plan = await buildPlan(now, until);
  plan.sync = sync;
  if (session) session.snapssWindow = { untilMin: plan.endOfDay ? null : plan.untilMin, ts: now.toISOString() };
  return it.detail ? formatPlanDetail(plan) : formatPlanCondensed(plan);
}

async function resolveNouveaux(it, session, now, sync, prospects) {
  const { since, label } = sinceFromPeriode(it.periode, session, now);
  const sinceIso = since.toISOString();
  const fresh = prospects.filter((p) => p.created_at && p.created_at >= sinceIso)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const lines = [];
  const banner = syncBanner(sync);
  if (banner) lines.push(banner);
  if (fresh.length === 0) {
    lines.push(`😴 Aucun nouveau lead ${label}.`);
    const arr = lastArrival(prospects, now);
    if (arr) lines.push(`Dernier arrivage : ${arr.when} (${arr.count} lead${arr.count > 1 ? 's' : ''}).`);
  } else {
    lines.push(`📥 ${fresh.length} nouveau${fresh.length > 1 ? 'x' : ''} lead${fresh.length > 1 ? 's' : ''} ${label} :`);
    for (const p of fresh.slice(0, 6)) {
      const seg = p.segment === 'Gratuit + carte' ? ' 💳' : '';
      lines.push(`• ${trunc(p.nom_entreprise, 28)} — ${METIER_EMOJI[p.metier] || '🏪'} ${p.metier || '?'} · ${STATUT_LABEL[p.statut] || p.statut}${seg}`);
    }
    if (fresh.length > 6) lines.push(`… +${fresh.length - 6} autres`);
    lines.push('« brief » pour les caser dans ta journée.');
  }
  return lines.join('\n');
}

async function resolveStats(session, now, sync, prospects) {
  const s = countBy(prospects, 'statut');
  const n = (k) => s[k] || 0;
  const nrp = n('NRP_1') + n('NRP_2') + n('NRP_3');
  const today0Iso = new Date(now.getTime() - parisMinutes(now) * 60000).toISOString();
  const todayCount = prospects.filter((p) => p.created_at && p.created_at >= today0Iso).length;
  const arr = lastArrival(prospects, now);
  const lines = [`📊 *Pipeline* — ${prospects.length} leads ${sync && sync.ok ? '✅' : '⚠️'}`];
  const banner = syncBanner(sync);
  if (banner) lines.push(banner);
  lines.push(
    `🔥 ${n('A_CLOSER')} à closer · 📌 ${n('RDV_PRIS')} RDV · ☎️ ${nrp} NRP (×3:${n('NRP_3')} ×2:${n('NRP_2')} ×1:${n('NRP_1')})`,
    `📞 ${n('APPELER')} à appeler · 🆕 ${n('NOUVEAU')} nouveaux`,
    `🏁 ${n('GAGNE')} gagnés · ${n('PERDU')} perdus · ${n('NO_SHOW')} no-show`,
    `📥 ${todayCount} arrivé${todayCount > 1 ? 's' : ''} aujourd'hui${arr ? ` (dernier : ${arr.when})` : ''}`,
  );
  return lines.join('\n');
}

function normalizeName(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

async function resolveFiche(it, now, sync, prospects) {
  const q = normalizeName(it.cible);
  if (!q) return '🤷 Dis-moi le nom du commerce (« fiche Yellow pizza »).';
  const scored = prospects.map((p) => {
    const name = normalizeName(p.nom_entreprise);
    if (!name) return { p, score: 0 }; // nom vide : ne doit jamais matcher
    let score = 0;
    if (name === q) score = 100;
    else if (name.includes(q) || (name.length >= 3 && q.includes(name))) score = 80;
    else {
      const qt = new Set(q.split(' ').filter((w) => w.length > 2));
      const hits = name.split(' ').filter((w) => qt.has(w)).length;
      score = hits > 0 ? 40 + hits * 10 : 0;
    }
    return { p, score };
  }).filter((x) => x.score >= 50).sort((a, b) => b.score - a.score);

  if (scored.length === 0) return `🤷 Rien trouvé pour « ${it.cible} » dans les ${prospects.length} leads.`;
  if (scored.length > 1 && scored[0].score < 100 && scored[1].score >= scored[0].score - 10) {
    const names = scored.slice(0, 3).map((x) => trunc(x.p.nom_entreprise, 24));
    return `🤔 Plusieurs leads matchent : ${names.join(' · ')} — précise ?`;
  }
  const p = scored[0].p;
  const lines = [];
  const banner = syncBanner(sync);
  if (banner) lines.push(banner);
  const contact = displayContact(p);
  lines.push(`🪪 *${p.nom_entreprise}*${contact ? ` — ${contact}` : ''}`);
  const seg = p.segment === 'Gratuit + carte' ? ' · 💳 CB ajoutée' : (p.segment ? ` · ${p.segment}` : '');
  lines.push(`${STATUT_LABEL[p.statut] || p.statut} · ${METIER_EMOJI[p.metier] || '🏪'} ${p.metier || 'métier ?'}${seg}`);
  if (p.telephone) lines.push(`📞 ${p.telephone}`);
  const slots = SLOTS_BY_METIER[p.metier] || SLOTS_DEFAULT;
  lines.push(`🕐 À appeler : ${slots.map(([a, b]) => `${fmtMin(a)}-${fmtMin(b)}`).join(' / ')}`);
  if (p.frustrations) lines.push(`📝 ${trunc(p.frustrations, 140)}`);
  if (p.created_at) lines.push(`Arrivé ${fmtParisWhen(new Date(p.created_at), now)} · statut ${p.statut === 'RDV_PRIS' ? '(heure du RDV : tes notes CRM)' : 'à jour de la dernière synchro'}`);
  return lines.join('\n');
}

function buildDigest(prospects, now, sync) {
  const p = parisParts(now);
  const s = countBy(prospects, 'statut');
  const m = countBy(prospects, 'metier');
  const hot = prospects.filter((x) => x.statut === 'A_CLOSER')
    .map((x) => `${x.nom_entreprise} (${x.metier || '?'}${x.segment === 'Gratuit + carte' ? ', CB ajoutée' : ''})`);
  const rdv = prospects.filter((x) => x.statut === 'RDV_PRIS')
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
    .slice(0, 5).map((x) => x.nom_entreprise);
  const today0Iso = new Date(now.getTime() - parisMinutes(now) * 60000).toISOString();
  const todayNew = prospects.filter((x) => x.created_at && x.created_at >= today0Iso).map((x) => x.nom_entreprise);
  const arr = lastArrival(prospects, now);
  return [
    `MAINTENANT : ${p.weekday} ${p.day} ${p.month}, ${fmtMin(p.hour * 60 + p.minute)} (Paris)`,
    `SYNCHRO CRM : ${sync && sync.ok ? 'OK (données fraîches)' : 'INDISPONIBLE (données de la dernière synchro réussie)'}`,
    `PIPELINE (${prospects.length} leads) : ${Object.entries(s).map(([k, v]) => `${k} ${v}`).join(' · ')}`,
    `A_CLOSER : ${hot.join(' ; ') || 'aucun'}`,
    `RDV_PRIS récents (heure exacte inconnue en base, notée dans les notes de Joachim) : ${rdv.join(' ; ') || 'aucun'}`,
    `NOUVEAUX AUJOURD'HUI : ${todayNew.length ? todayNew.join(' ; ') : 'aucun'}${arr ? ` — dernier arrivage ${arr.when} (${arr.count} leads)` : ''}`,
    `MÉTIERS : ${Object.entries(m).map(([k, v]) => `${k} ${v}`).join(' · ')}`,
  ].join('\n');
}

async function resolveLibre(text, session, now, sync, prospects) {
  const digest = buildDigest(prospects, now, sync);
  let data;
  try {
    data = await callGroq([
    {
      role: 'system',
      content: `Tu es l'assistant CRM personnel de Joachim sur WhatsApp. ${WORK_RULES}\nRÈGLES DE RÉPONSE : utilise EXCLUSIVEMENT les données du bloc DATA (elles viennent de la base à l'instant). Aucun chiffre, nom ou fait qui n'y figure pas. Si l'info n'y est pas, dis-le franchement et propose "brief", "stats", "nouveaux" ou "fiche [nom]". Ton direct, 4 lignes max, pas de blabla.`,
    },
    { role: 'user', content: `DATA:\n${digest}\n\nQUESTION DE JOACHIM : ${String(text).slice(0, 400)}` },
  ], { temperature: 0.3, max_tokens: 220, module: 'snapss-assistant' });
  } catch (err) {
    // LLM down ≠ assistant muet : mini-état déterministe + guide des commandes
    console.warn('[SNAPSS-ASSISTANT] LLM libre KO, réponse dégradée:', err.message);
    const s = countBy(prospects, 'statut');
    const banner = syncBanner(sync);
    return [
      ...(banner ? [banner] : []),
      "🧠 Ma tête IA ne répond pas, voilà l'essentiel :",
      `🔥 ${s.A_CLOSER || 0} à closer · 📌 ${s.RDV_PRIS || 0} RDV · ☎️ ${(s.NRP_1 || 0) + (s.NRP_2 || 0) + (s.NRP_3 || 0)} NRP · 📞 ${s.APPELER || 0} à appeler · 🆕 ${s.NOUVEAU || 0} nouveaux`,
      'Précise avec « brief », « stats », « nouveaux » ou « fiche [nom] ».',
    ].join('\n');
  }
  const answer = extractContent(data);
  if (!answer) throw new Error('réponse LLM vide');
  const banner = syncBanner(sync);
  return banner ? `${banner}\n${answer}` : answer;
}

// ------------------------------------------------------------------- entrée

/** Résolution pure (testable) : intent déjà classifié → texte de réponse. */
async function resolveSnapss(it, session, now, text) {
  const sync = await runSyncSafe(); // à jour à chaque instant — avant CHAQUE réponse
  if (it.intent === 'plan') return await resolvePlan(it, session, now, sync);
  const prospects = await fetchAllProspects();
  let reply;
  if (it.intent === 'nouveaux') reply = await resolveNouveaux(it, session, now, sync, prospects);
  else if (it.intent === 'stats') reply = await resolveStats(session, now, sync, prospects);
  else if (it.intent === 'fiche') reply = await resolveFiche(it, now, sync, prospects);
  else reply = await resolveLibre(text, session, now, sync, prospects);
  return reply;
}

/**
 * Point d'entrée appelé par whatsapp/routes.js sur chaque texte en session idle.
 * @returns {Promise<boolean>} true si le message était pour l'assistant snapss.
 */
async function tryHandleSnapssMessage(from, text) {
  let it;
  try {
    it = await classifySnapss(text);
  } catch (err) {
    console.warn('[SNAPSS-ASSISTANT] classification KO → pipeline immo:', err.message);
    return false;
  }
  if (!it) return false;

  const { sendTextMessage } = require('../whatsapp/client');
  const { getSession } = require('../whatsapp/flows');
  const now = new Date();
  console.log(`[SNAPSS-ASSISTANT] ${from} → intent:${it.intent}`);
  await sendTextMessage(from, '🔄').catch(() => {});

  let session = null;
  try { session = await getSession(from); } catch (_) { /* session KO ≠ réponse KO */ }

  try {
    const reply = await resolveSnapss(it, session, now, text);
    await sendTextMessage(from, reply);
    // Baseline "depuis la dernière fois" — après réponse porteuse d'état
    if (session && ['plan', 'nouveaux', 'stats'].includes(it.intent)) {
      session.snapssLastCheck = now.toISOString();
    }
  } catch (err) {
    console.error('[SNAPSS-ASSISTANT] échec réponse:', err.message);
    await sendTextMessage(from, '❌ Couac en lisant la base — réessaie dans 1 min.').catch(() => {});
  }
  return true;
}

module.exports = {
  tryHandleSnapssMessage, classifySnapss, resolveSnapss, quickIntent,
  sinceFromPeriode, buildDigest, fmtParisWhen,
};
