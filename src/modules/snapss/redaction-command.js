/**
 * snapss/redaction-command.js — Commande WhatsApp « recap|promo [nom] [entreprise] ».
 * Génération de brouillon à la demande, EN PARALLÈLE du flux automatique post-call
 * (message_a_rediger) — ne le remplace pas, ne le modifie pas.
 * Résolution du lead : exact (nom + entreprise) → approximatif proposé (typo, ordre
 * des mots) → liste numérotée si ambigu → refus clair si rien. Jamais de génération
 * sur un lead incertain, jamais d'envoi au prospect : brouillon à valider.
 */

const { supabase } = require('../../shared/supabase');
const { snapssGet } = require('./client');
const { normalize } = require('./matching');
const { genererRecap, genererCodePromo } = require('./redaction');
const { sendTextMessage } = require('../whatsapp/client');
const { getSession } = require('../whatsapp/flows');
const { saveSession } = require('../whatsapp/session-store');

const CMD_RE = /^\/?(recap|promo)\s+(\S+)\s+(.+)$/i;
const PENDING_TTL_MS = 15 * 60 * 1000;
const MAX_LIST = 8;
const YES_RE = /^\s*(oui|ok|yes|ouais|vas.?y|valide)\s*[!.]*\s*$/i;
const NO_RE = /^\s*(non|nan|no|annule|annuler)\s*[!.]*\s*$/i;

/** Forme compacte : normalisée sans espaces ("UNICARouen" ≡ "unica rouen"). */
function squash(s) {
  return normalize(s).replace(/ /g, '');
}

/** Distance de Levenshtein bornée (chaînes courtes uniquement). */
function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Tous les mots (≥ 2 car) se retrouvent dans la forme compacte, et la couvrent à 80 %.
 *  Gère l'ordre inversé face aux noms collés en base ("Rouen Unica" ≡ "UNICARouen"). */
function tokensCoverSquash(tokens, sq) {
  if (!tokens.length || !sq) return false;
  let total = 0;
  for (const t of tokens) {
    if (t.length < 2 || !sq.includes(t)) return false;
    total += t.length;
  }
  return total >= sq.length * 0.8;
}

/** 'exact' | 'fuzzy' | null — tolère typo (lev ≤ 2), ordre des mots, inclusion. */
function matchLevel(saisie, valeurBase) {
  const a = squash(saisie);
  const b = squash(valeurBase);
  if (!a || !b) return null;
  if (a === b) return 'exact';
  // même ensemble de mots, ordre différent ("Centre du Restaurant" ≡ "Restaurant du Centre")
  const ta = normalize(saisie).split(' ').sort().join(' ');
  const tb = normalize(valeurBase).split(' ').sort().join(' ');
  if (ta && ta === tb) return 'fuzzy';
  const wordsA = normalize(saisie).split(' ').filter(Boolean);
  const wordsB = normalize(valeurBase).split(' ').filter(Boolean);
  if (tokensCoverSquash(wordsA, b) || tokensCoverSquash(wordsB, a)) return 'fuzzy';
  if (a.length >= 4 && b.length >= 4) {
    if (a.includes(b) || b.includes(a)) return 'fuzzy';
    if (levenshtein(a, b) <= 2) return 'fuzzy';
  }
  return null;
}

/** Étiquette lisible : "QC Barber (Cameron) — WELLNESS". */
function label(p) {
  const base = p.nom_contact ? `${p.nom_entreprise} (${p.nom_contact})` : p.nom_entreprise;
  return p.secteur ? `${base} — ${p.secteur}` : base;
}

/**
 * Résout « nom + entreprise » contre la table prospects (les DEUX ensemble, pas le nom seul).
 * @returns {Promise<{status:'exact'|'propose'|'multiple'|'none', matches:Array}>}
 */
async function resolveLead(nom, entreprise) {
  if (!supabase) throw new Error('REDACTION_UNAVAILABLE: Supabase non configuré');
  const { data, error } = await supabase
    .from('prospects')
    .select('id, snapss_id, nom_entreprise, nom_contact, secteur')
    .not('nom_entreprise', 'is', null);
  if (error) throw new Error(`REDACTION_SELECT_FAILED: ${error.message}`);

  const scored = [];
  for (const p of data || []) {
    const ent = matchLevel(entreprise, p.nom_entreprise);
    if (!ent) continue; // l'entreprise doit matcher au moins approximativement
    const contact = p.nom_contact ? matchLevel(nom, p.nom_contact) : null;
    if (contact === 'exact' && ent === 'exact') scored.push({ p, level: 'exact' });
    // approx : contact approché, ou contact absent en base mais entreprise exacte
    else if (contact || (!p.nom_contact && ent === 'exact')) scored.push({ p, level: 'fuzzy' });
  }

  const exact = scored.filter((s) => s.level === 'exact').map((s) => s.p);
  if (exact.length === 1) return { status: 'exact', matches: exact };
  if (exact.length > 1) return { status: 'multiple', matches: exact.slice(0, MAX_LIST) };

  const fuzzy = scored.map((s) => s.p);
  if (fuzzy.length === 1) return { status: 'propose', matches: fuzzy };
  if (fuzzy.length > 1) return { status: 'multiple', matches: fuzzy.slice(0, MAX_LIST) };
  return { status: 'none', matches: [] };
}

/** Dernier appel analysé lié à ce prospect (calls.analysis), ou null. */
async function getLatestAnalysis(prospectId) {
  const { data, error } = await supabase
    .from('calls')
    .select('analysis, created_at')
    .eq('prospect_id', prospectId)
    .not('analysis', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) throw new Error(`REDACTION_CALLS_FAILED: ${error.message}`);
  return data && data[0] ? data[0].analysis : null;
}

// Nom du closer via GET /me — jamais de signature en dur. Cache 1 h.
let _closerCache = { nom: null, expiry: 0 };
async function getCloserName() {
  if (_closerCache.nom && Date.now() < _closerCache.expiry) return _closerCache.nom;
  const me = await snapssGet('/me');
  const nom = (me && (me.nom || me.name || me.fullName || (me.user && me.user.nom))) || null;
  if (!nom) throw new Error('REDACTION_NO_CLOSER: GET /me sans nom exploitable');
  _closerCache = { nom: String(nom).trim(), expiry: Date.now() + 3600000 };
  return _closerCache.nom;
}

/**
 * Génère le brouillon pour un prospect résolu et construit la réponse WhatsApp.
 * Sans appel analysé : brouillon quand même, mais signalé, et le prompt interdit
 * toute référence à une discussion passée (pas de resume_factuel fictif).
 * @returns {Promise<string>} texte à renvoyer à l'expéditeur
 */
async function buildDraftReply(type, prospect) {
  const closerName = await getCloserName();
  const analysis = await getLatestAnalysis(prospect.id);
  const lead = { nom: prospect.nom_contact, entreprise: prospect.nom_entreprise, secteur: prospect.secteur };

  const generer = type === 'promo' ? genererCodePromo : genererRecap;
  const draft = await generer(analysis || {}, lead, closerName);
  if (!draft) return '⚠️ La génération du brouillon a échoué (voir logs). Réessaie.';

  const avertissement = analysis
    ? ''
    : '\n\n⚠️ Aucun appel analysé pour ce lead : brouillon sans contexte d\'appel.';
  return `📝 Brouillon ${type} pour ${label(prospect)} :\n\n${draft}${avertissement}\n\nRelis avant d'envoyer — rien ne part automatiquement.`;
}

async function generateAndSend(from, type, prospect) {
  try {
    await sendTextMessage(from, await buildDraftReply(type, prospect)).catch(() => {});
  } catch (err) {
    console.error(`[redaction-command] Génération failed: ${err.message}`);
    await sendTextMessage(from, `⚠️ Impossible de générer le brouillon : ${err.message}`).catch(() => {});
  }
}

/**
 * Point d'entrée texte : « recap|promo [nom] [entreprise] ».
 * @returns {Promise<boolean>} true si le texte était une commande recap/promo (gérée)
 */
async function handleRedactionCommand(from, text) {
  const cleaned = (text || '').trim();
  if (!/^\/?(recap|promo)\b/i.test(cleaned)) return false;

  const m = cleaned.match(CMD_RE);
  if (!m) {
    await sendTextMessage(from, 'Format : « recap [nom] [entreprise] » ou « promo [nom] [entreprise] ». Ex : recap Cameron Garage du Centre').catch(() => {});
    return true;
  }
  const type = m[1].toLowerCase();
  const nom = m[2];
  const entreprise = m[3].trim();

  let resolution;
  try {
    resolution = await resolveLead(nom, entreprise);
  } catch (err) {
    console.error(`[redaction-command] Résolution failed: ${err.message}`);
    await sendTextMessage(from, '⚠️ Recherche du lead impossible (voir logs). Réessaie.').catch(() => {});
    return true;
  }

  if (resolution.status === 'none') {
    await sendTextMessage(from, `Aucun lead trouvé pour « ${nom} ${entreprise} » (nom + entreprise). Vérifie l'orthographe ou le nom exact de l'entreprise. Rien n'a été généré.`).catch(() => {});
    return true;
  }

  if (resolution.status === 'exact') {
    await sendTextMessage(from, `Je rédige le brouillon ${type} pour ${label(resolution.matches[0])}…`).catch(() => {});
    await generateAndSend(from, type, resolution.matches[0]);
    return true;
  }

  // propose / multiple → il faut une réponse d'Arthur : on pose un état de session.
  const session = await getSession(from);
  if (session.state && session.state !== 'idle' && session.state !== 'attente_redaction') {
    await sendTextMessage(from, 'Tu as une validation en cours. Termine-la (ou réponds « non »), puis relance la commande.').catch(() => {});
    return true;
  }
  session.state = 'attente_redaction';
  session.pending_redaction = {
    type,
    mode: resolution.status === 'propose' ? 'confirm' : 'choose',
    candidates: resolution.matches.map((p) => ({ id: p.id, snapss_id: p.snapss_id, nom_entreprise: p.nom_entreprise, nom_contact: p.nom_contact, secteur: p.secteur })),
    created_at: Date.now(),
  };
  await saveSession(from, session);

  if (resolution.status === 'propose') {
    await sendTextMessage(from, `Pas de correspondance exacte pour « ${nom} ${entreprise} ». Tu veux dire ${label(resolution.matches[0])} ? (oui / non)`).catch(() => {});
  } else {
    const list = resolution.matches.map((p, i) => `${i + 1}. ${label(p)}`).join('\n');
    await sendTextMessage(from, `Plusieurs leads possibles pour « ${nom} ${entreprise} » :\n${list}\nLequel ? (réponds par le numéro, ou « non »)`).catch(() => {});
  }
  return true;
}

/**
 * Réponse d'Arthur pendant l'état attente_redaction (oui / non / numéro).
 * @returns {Promise<boolean>} true si géré
 */
async function handleRedactionReply(from, text) {
  const session = await getSession(from);
  if (session.state !== 'attente_redaction' || !session.pending_redaction) return false;

  const pending = session.pending_redaction;
  const reset = async () => {
    session.state = 'idle';
    delete session.pending_redaction;
    await saveSession(from, session);
  };

  if (!pending.created_at || Date.now() - pending.created_at > PENDING_TTL_MS) {
    await reset();
    await sendTextMessage(from, 'Demande de brouillon expirée. Relance la commande recap/promo.').catch(() => {});
    return true;
  }

  const t = (text || '').trim();
  if (NO_RE.test(t)) {
    await reset();
    await sendTextMessage(from, 'OK, annulé. Rien n\'a été généré.').catch(() => {});
    return true;
  }

  if (pending.mode === 'confirm') {
    if (YES_RE.test(t)) {
      const prospect = pending.candidates[0];
      await reset();
      await sendTextMessage(from, `Je rédige le brouillon ${pending.type} pour ${label(prospect)}…`).catch(() => {});
      await generateAndSend(from, pending.type, prospect);
      return true;
    }
    await sendTextMessage(from, 'Réponds « oui » pour ce lead, ou « non » pour annuler.').catch(() => {});
    return true;
  }

  // mode 'choose'
  const num = t.match(/^\s*(\d{1,2})\s*$/);
  if (num) {
    const idx = parseInt(num[1], 10) - 1;
    if (idx >= 0 && idx < pending.candidates.length) {
      const prospect = pending.candidates[idx];
      await reset();
      await sendTextMessage(from, `Je rédige le brouillon ${pending.type} pour ${label(prospect)}…`).catch(() => {});
      await generateAndSend(from, pending.type, prospect);
      return true;
    }
    await sendTextMessage(from, `Numéro invalide. Choisis entre 1 et ${pending.candidates.length}, ou « non ».`).catch(() => {});
    return true;
  }
  await sendTextMessage(from, `Réponds par le numéro (1-${pending.candidates.length}) ou « non ».`).catch(() => {});
  return true;
}

module.exports = { handleRedactionCommand, handleRedactionReply, resolveLead, buildDraftReply, getLatestAnalysis };
