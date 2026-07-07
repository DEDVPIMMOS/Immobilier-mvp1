/**
 * snapss/redaction-command.js — Commande WhatsApp « recap|promo … » en langage naturel
 * (ex. « recap de l'offre à 35 pour magali cafe du centre »). Génération de brouillon
 * à la demande, EN PARALLÈLE du flux automatique post-call (message_a_rediger).
 * Le texte est interprété par Groq (type, lead, plan forcé, instruction additionnelle),
 * puis : résolution du lead exact (nom + entreprise) → approximatif proposé (typo,
 * ordre des mots) → liste numérotée si ambigu → refus clair si rien. Jamais de
 * génération sur un lead incertain, jamais d'envoi au prospect : brouillon à valider.
 */

const { supabase } = require('../../shared/supabase');
const { callGroq, extractContent, MODEL_8B } = require('../../shared/groq-client');
const { sanitizeForPrompt, extractFirstJSON } = require('../../shared/helpers');
const { snapssGet } = require('./client');
const { normalize } = require('./matching');
const { genererRecap, genererCodePromo } = require('./redaction');
const { sendTextMessage } = require('../whatsapp/client');
const { getSession } = require('../whatsapp/flows');
const { saveSession } = require('../whatsapp/session-store');

// « recap »/« promo » n'importe où dans la phrase (Arthur écrit « Ok je veux un recap
// pour… »), en mot entier pour ne pas capter « promotion »/« récapitalisation ».
const TRIGGER_RE = /\b(r[ée]caps?|r[ée]capitulatifs?|promos?|code[ -]?promos?)\b/i;
const PROMO_RE = /\b(promos?|code[ -]?promos?)\b/i;
const PENDING_TTL_MS = 15 * 60 * 1000;
const MAX_LIST = 8;
const YES_RE = /^\s*(oui|ok|yes|ouais|vas.?y|valide)\s*[!.]*\s*$/i;
const NO_RE = /^\s*(non|nan|no|annule|annuler)\s*[!.]*\s*$/i;
const PLANS_VALIDES = [35, 59, 107, 599];
// Plans lus en CODE (pas par le 8b, peu fiable là-dessus) : tous les prix cités dans
// la commande, dans l'ordre, dédupliqués. \b évite de capter un prix dans un autre nombre.
// Un seul plan → offre forcée ; plusieurs → présentation multi-paliers.
const PLAN_RE = /\b(35|59|107|599)\b/g;
function plansMentioned(text) {
  const found = String(text).match(PLAN_RE);
  if (!found) return [];
  const out = [];
  for (const s of found) {
    const n = Number(s);
    if (PLANS_VALIDES.includes(n) && !out.includes(n)) out.push(n);
  }
  return out;
}

// Extraction sur le modèle 8b : tâche simple, et quota tokens/minute Groq SÉPARÉ
// du 70b — la génération du brouillon (70b) peut partir juste derrière sans 429.
const EXTRACTION_PROMPT = `Tu extrais l'intention d'une commande envoyée par un commercial Snapss à son assistant. La commande demande un brouillon de message pour un prospect, en langage libre.

Réponds UNIQUEMENT avec un objet JSON valide, sans texte autour :
{
  "type": "recap" | "code_promo",              // "promo", "code promo" → "code_promo" ; sinon "recap"
  "nom": <string|null>,                        // prénom/nom du CONTACT prospect, tel qu'écrit dans le message, sinon null
  "entreprise": <string|null>,                 // entreprise du prospect, même partielle, sans article initial, sinon null
  "instruction_additionnelle": <string|null>   // la consigne du commercial à intégrer au message, RECOPIÉE mot pour mot depuis SON message ci-dessous, sinon null
}

Règles STRICTES : n'invente RIEN, ne complète RIEN — tout champ non présent dans le message vaut null. Nom et entreprise peuvent apparaître dans n'importe quel ordre et formulation. Un mot générique ("garage", "café") peut être l'entreprise. Pour instruction_additionnelle : extrais UNIQUEMENT le texte réel du message du commercial (jamais un exemple, jamais une phrase inventée) ; n'y mets PAS le nom du lead ni un prix/plan ; si le commercial ne donne aucune consigne de contenu, mets null. Ne t'occupe PAS des prix ou plans mentionnés : ils sont traités ailleurs, ignore-les.`;

/**
 * Interprète la commande en langage naturel via Groq (8b) et valide le JSON.
 * @returns {Promise<{type:'recap'|'code_promo'|null, nom:string|null, entreprise:string|null, plans_forces:number[], instruction_additionnelle:string|null}>}
 */
async function extractIntent(text) {
  // DÉROGATION à la règle MAX_TOKENS ≥ 8000 : le quota tokens/minute Groq du 8b est
  // < 8000, donc max_tokens 8000 → HTTP 413 systématique sur ce modèle. La règle vise
  // les gros JSON d'analyse tronqués ; ici la sortie fait ~100 tokens, 1000 est large.
  const response = await callGroq(
    [
      { role: 'system', content: EXTRACTION_PROMPT },
      { role: 'user', content: sanitizeForPrompt(text, 2000) },
    ],
    { temperature: 0.1, max_tokens: 1000, json: true, module: 'snapss-redaction-intent', model: MODEL_8B, timeout: 30000 },
  );
  const raw = JSON.parse(extractFirstJSON(extractContent(response)) || '{}');
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return {
    type: raw.type === 'code_promo' ? 'code_promo' : raw.type === 'recap' ? 'recap' : null,
    nom: str(raw.nom),
    entreprise: str(raw.entreprise),
    plans_forces: plansMentioned(text), // déterministe, pas via le LLM
    instruction_additionnelle: str(raw.instruction_additionnelle),
  };
}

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
  // tous les mots saisis sont des mots du nom en base ("cafe du centre" ⊆ "CAFE RESTAURANT DU CENTRE")
  if (wordsA.length >= 2 && wordsA.join('').length >= 6 && wordsA.every((t) => wordsB.includes(t))) return 'fuzzy';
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

// Articles/prépositions en tête d'entreprise ("du garage" → "garage") : l'extraction LLM
// est censée les retirer mais n'est pas fiable — on nettoie toujours côté code.
const ARTICLES = new Set(['le', 'la', 'les', 'l', 'un', 'une', 'du', 'de', 'des', 'd', 'au', 'aux', 'chez']);
function stripLeadingArticles(s) {
  const mots = normalize(s).split(' ').filter(Boolean);
  while (mots.length > 1 && ARTICLES.has(mots[0])) mots.shift();
  return mots.join(' ');
}

/**
 * Résout « nom + entreprise » contre la table prospects (les DEUX ensemble, pas le nom seul).
 * @returns {Promise<{status:'exact'|'propose'|'multiple'|'none', matches:Array}>}
 */
async function resolveLead(nom, entrepriseBrute) {
  if (!supabase) throw new Error('REDACTION_UNAVAILABLE: Supabase non configuré');
  const entreprise = stripLeadingArticles(entrepriseBrute);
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

/** "code_promo" → "promo" pour les messages à Arthur. */
function displayType(type) {
  return type === 'code_promo' ? 'promo' : type;
}

/**
 * Génère le brouillon pour un prospect résolu et construit la réponse WhatsApp.
 * Sans appel analysé : brouillon quand même, mais signalé, et le prompt interdit
 * toute référence à une discussion passée (pas de resume_factuel fictif).
 * @param {Object} [options] - { plans_forces:number[], instruction_additionnelle } extraits de la commande.
 *   plans_forces remplace le plan déduit pour CETTE génération (rien en base) ; 2+ → multi-paliers.
 * @returns {Promise<string>} texte à renvoyer à l'expéditeur
 */
async function buildDraftReply(type, prospect, options = {}) {
  const closerName = await getCloserName();
  const analysis = await getLatestAnalysis(prospect.id);
  const lead = { nom: prospect.nom_contact, entreprise: prospect.nom_entreprise, secteur: prospect.secteur };
  const plansForces = Array.isArray(options.plans_forces) ? options.plans_forces : [];

  const generer = type === 'code_promo' ? genererCodePromo : genererRecap;
  const draft = await generer(analysis || {}, lead, closerName, {
    plansForces,
    instructionAdditionnelle: options.instruction_additionnelle || null,
  });
  if (!draft) return '⚠️ La génération du brouillon a échoué (voir logs). Réessaie.';

  const notes = [];
  if (!analysis) notes.push('⚠️ Aucun appel analysé pour ce lead : brouillon sans contexte d\'appel.');
  if (plansForces.length === 1) notes.push(`Plan forcé par ta commande : ${plansForces[0]} € (rien n'est écrit en base).`);
  else if (plansForces.length > 1) notes.push(`Offres présentées : ${plansForces.join(' / ')} € (rien n'est écrit en base).`);
  const suffixe = notes.length ? `\n\n${notes.join('\n')}` : '';
  return `📝 Brouillon ${displayType(type)} pour ${label(prospect)} :\n\n${draft}${suffixe}\n\nRelis avant d'envoyer — rien ne part automatiquement.`;
}

async function generateAndSend(from, type, prospect, options) {
  try {
    await sendTextMessage(from, await buildDraftReply(type, prospect, options)).catch(() => {});
  } catch (err) {
    console.error(`[redaction-command] Génération failed: ${err.message}`);
    await sendTextMessage(from, `⚠️ Impossible de générer le brouillon : ${err.message}`).catch(() => {});
  }
}

/**
 * Point d'entrée texte : commande en langage naturel commençant par recap|promo.
 * Ex. « recap de l'offre à 35 pour magali cafe du centre », « promo Cameron QC Barber ».
 * @returns {Promise<boolean>} true si le texte était une commande recap/promo (gérée)
 */
async function handleRedactionCommand(from, text) {
  const cleaned = (text || '').trim();
  if (!TRIGGER_RE.test(cleaned)) return false;

  let intent;
  try {
    intent = await extractIntent(cleaned);
  } catch (err) {
    console.error(`[redaction-command] Extraction intention failed: ${err.message}`);
    await sendTextMessage(from, '⚠️ Je n\'ai pas réussi à interpréter ta commande (voir logs). Réessaie.').catch(() => {});
    return true;
  }
  // Type manquant dans le JSON → le mot-clé de déclenchement tranche.
  if (!intent.type) intent.type = PROMO_RE.test(cleaned) ? 'code_promo' : 'recap';

  if (!intent.nom || !intent.entreprise) {
    await sendTextMessage(from, 'Je n\'ai pas identifié le lead : il me faut le nom ET l\'entreprise. Ex : « recap pour Magali du Café du Centre ». Rien n\'a été généré.').catch(() => {});
    return true;
  }

  let resolution;
  try {
    resolution = await resolveLead(intent.nom, intent.entreprise);
  } catch (err) {
    console.error(`[redaction-command] Résolution failed: ${err.message}`);
    await sendTextMessage(from, '⚠️ Recherche du lead impossible (voir logs). Réessaie.').catch(() => {});
    return true;
  }

  const options = { plans_forces: intent.plans_forces, instruction_additionnelle: intent.instruction_additionnelle };

  if (resolution.status === 'none') {
    await sendTextMessage(from, `Aucun lead trouvé pour « ${intent.nom} ${intent.entreprise} » (nom + entreprise). Vérifie l'orthographe ou le nom exact de l'entreprise. Rien n'a été généré.`).catch(() => {});
    return true;
  }

  if (resolution.status === 'exact') {
    await sendTextMessage(from, `Je rédige le brouillon ${displayType(intent.type)} pour ${label(resolution.matches[0])}…`).catch(() => {});
    await generateAndSend(from, intent.type, resolution.matches[0], options);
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
    type: intent.type,
    plans_forces: intent.plans_forces,
    instruction_additionnelle: intent.instruction_additionnelle,
    mode: resolution.status === 'propose' ? 'confirm' : 'choose',
    candidates: resolution.matches.map((p) => ({ id: p.id, snapss_id: p.snapss_id, nom_entreprise: p.nom_entreprise, nom_contact: p.nom_contact, secteur: p.secteur })),
    created_at: Date.now(),
  };
  await saveSession(from, session);

  if (resolution.status === 'propose') {
    await sendTextMessage(from, `Pas de correspondance exacte pour « ${intent.nom} ${intent.entreprise} ». Tu veux dire ${label(resolution.matches[0])} ? (oui / non)`).catch(() => {});
  } else {
    const list = resolution.matches.map((p, i) => `${i + 1}. ${label(p)}`).join('\n');
    await sendTextMessage(from, `Plusieurs leads possibles pour « ${intent.nom} ${intent.entreprise} » :\n${list}\nLequel ? (réponds par le numéro, ou « non »)`).catch(() => {});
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

  const options = { plans_forces: pending.plans_forces, instruction_additionnelle: pending.instruction_additionnelle };

  if (pending.mode === 'confirm') {
    if (YES_RE.test(t)) {
      const prospect = pending.candidates[0];
      await reset();
      await sendTextMessage(from, `Je rédige le brouillon ${displayType(pending.type)} pour ${label(prospect)}…`).catch(() => {});
      await generateAndSend(from, pending.type, prospect, options);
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
      await sendTextMessage(from, `Je rédige le brouillon ${displayType(pending.type)} pour ${label(prospect)}…`).catch(() => {});
      await generateAndSend(from, pending.type, prospect, options);
      return true;
    }
    await sendTextMessage(from, `Numéro invalide. Choisis entre 1 et ${pending.candidates.length}, ou « non ».`).catch(() => {});
    return true;
  }
  await sendTextMessage(from, `Réponds par le numéro (1-${pending.candidates.length}) ou « non ».`).catch(() => {});
  return true;
}

module.exports = { handleRedactionCommand, handleRedactionReply, extractIntent, resolveLead, buildDraftReply, getLatestAnalysis };
