/**
 * snapss/redaction-command.js — Commande WhatsApp « recap|promo … » en langage naturel
 * (ex. « recap de l'offre à 29 pour magali cafe du centre »). Génération de brouillon
 * à la demande, EN PARALLÈLE du flux automatique post-call (message_a_rediger).
 * Le texte est interprété par Groq (type, lead, plan forcé, instruction additionnelle),
 * puis : résolution du lead exact (nom + entreprise) → approximatif proposé (typo,
 * ordre des mots) → liste numérotée si ambigu → refus clair si rien. Jamais de
 * génération sur un lead incertain, jamais d'envoi au prospect : brouillon à valider.
 */

const { supabase } = require('../../shared/supabase');
const { callGroq, extractContent, MODEL_8B } = require('../../shared/groq-client');
const { sanitizeForPrompt, extractFirstJSON } = require('../../shared/helpers');
const { snapssGet, getCloserName } = require('./client');
const { normalize } = require('./matching');
const { syncLeads, getLiveSnapshot } = require('./sync');
const { resolveCloser, UNKNOWN_MSG } = require('./closers');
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
const YES_RE = /^\s*(oui|ok|yes|ouais|vas.?y|valide|c'?est bon|parfait|carr[ée]ment)\s*[!.]*\s*$/i;
const NO_RE = /^\s*(non|nan|no|annule|annuler|pas lui|pas elle|mauvais|pas le bon|pas la bonne|c'?est pas (lui|elle|le bon|la bonne|[çc]a))\s*[!.]*\s*$/i;
// Message ENTIER d'approbation → on sort de la boucle de retouche (pas d'auto-envoi).
// "ok mais tutoie" ne matche pas (ancré début→fin) → traité comme une retouche.
const APPROVE_RE = /^\s*(c'?est bon|c'?est parfait|parfait|nickel|impec+able?|impec|ok|okay|ça me va|ca me va|ça marche|ca marche|valid[ée]|merci|c'?est tout bon|top|envoie|envoie[ -]?le)\s*[!.…]*\s*$/i;
const PLANS_VALIDES = [35, 59, 107, 599]; // paliers MENSUELS sans engagement (le défaut présenté)
// Prix ANNUELS (mensualité avec engagement annuel) → palier mensuel équivalent. Un prix annuel
// cité dans la commande ("recap à 29") vaut demande EXPLICITE de l'annuel (comme le mot "annuel").
const ANNUEL_VERS_MENSUEL = { 29: 35, 49: 59, 89: 107, 499: 599 };
const ANNUEL_RE = /\bannuell?e?s?\b|\bà l'ann[ée]e\b|\bengagement\b/i;
// Plans lus en CODE (pas par le 8b, peu fiable là-dessus) : tous les prix cités dans
// la commande, dans l'ordre, dédupliqués. \b évite de capter un prix dans un autre nombre.
// Un seul plan → offre forcée ; plusieurs → présentation multi-paliers.
const PLAN_RE = /\b(29|35|49|59|89|107|499|599)\b/g;
function plansMentioned(text) {
  const found = String(text).match(PLAN_RE);
  if (!found) return [];
  const out = [];
  for (const s of found) {
    const n = ANNUEL_VERS_MENSUEL[Number(s)] || Number(s); // prix annuel cité → son palier
    if (PLANS_VALIDES.includes(n) && !out.includes(n)) out.push(n);
  }
  return out;
}
/** Le closer demande-t-il EXPLICITEMENT le tarif annuel ? (mot "annuel"/engagement, ou prix annuel cité) */
function annuelDemande(text) {
  const t = String(text || '');
  if (ANNUEL_RE.test(t)) return true;
  return (t.match(PLAN_RE) || []).some((s) => ANNUEL_VERS_MENSUEL[Number(s)] !== undefined);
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

/** Un mot saisi correspond-il à AU MOINS un mot du nom en base ? (égalité, inclusion, ou typo). */
function tokenMatchesAny(tok, baseTokens) {
  for (const b of baseTokens) {
    if (tok === b) return true;
    if (tok.length >= 4 && b.length >= 4 && (b.includes(tok) || tok.includes(b))) return true;
    const tol = Math.max(tok.length, b.length) >= 7 ? 2 : 1; // 1 faute (mots courts), 2 (mots longs)
    if (Math.abs(tok.length - b.length) <= tol && levenshtein(tok, b) <= tol) return true;
  }
  return false;
}

/**
 * 'exact' | 'fuzzy' | null. Tolérant : nom partiel + faute de frappe gérés par
 * recouvrement de tokens (≥ 60 % des mots saisis retrouvés dans le nom en base,
 * chaque mot à ± 1-2 fautes près). Tout non-exact → proposé/listé, jamais auto-utilisé.
 */
function matchLevel(saisie, valeurBase) {
  const a = squash(saisie);
  const b = squash(valeurBase);
  if (!a || !b) return null;
  if (a === b) return 'exact';
  const wordsA = normalize(saisie).split(' ').filter((w) => w.length >= 2);
  const wordsB = normalize(valeurBase).split(' ').filter(Boolean);
  if (!wordsA.length || !wordsB.length) return null;
  // mêmes mots significatifs, ordre différent → aussi bon qu'exact
  const sig = (arr) => arr.filter((w) => w.length >= 2).sort().join(' ');
  if (sig(wordsA) && sig(wordsA) === sig(wordsB)) return 'exact';
  // recouvrement de tokens avec tolérance de faute (partiel + typo)
  const matched = wordsA.filter((t) => tokenMatchesAny(t, wordsB)).length;
  if (matched / wordsA.length >= 0.6) return 'fuzzy';
  // noms d'un seul bloc : inclusion ou faute globale
  if (a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a))) return 'fuzzy';
  if (a.length >= 5 && b.length >= 5 && levenshtein(a, b) <= 2) return 'fuzzy';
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

// Normalise un numéro pour wa.me : chiffres seuls, indicatif pays, sans "+" ni 0 initial.
// "0665291626" et "+33 6 65 29 16 26" → "33665291626". Délègue à la source unique phone.js
// (même logique que l'affichage E.164 des fiches — un seul normaliseur dans tout le module).
function normalizePhone(raw) {
  return require('./phone').waDigits(raw);
}

/** Lien wa.me pré-rempli avec le message (URL-encodé), ou null si pas de numéro exploitable. */
function waLink(telephone, message) {
  const num = normalizePhone(telephone);
  if (!num) return null;
  return `https://wa.me/${num}?text=${encodeURIComponent(message)}`;
}

/**
 * Résout « nom + entreprise » contre la table prospects (les DEUX ensemble, pas le nom seul).
 * MULTI-CLOSER : restreint aux leads DU closer (snapshot live de SA clé) — jamais la table
 * partagée entière (sinon on générerait un recap sur le lead d'un autre closer). Fail-closed :
 * snapshot vide → aucun candidat (l'appelant réamorce via syncLeads puis retente).
 * @param {string} nom
 * @param {string} entrepriseBrute
 * @param {{numero?:string}} [closer] - closer courant (bucket du snapshot ; défaut '__env__')
 * @returns {Promise<{status:'exact'|'propose'|'multiple'|'none', matches:Array}>}
 */
async function resolveLead(nom, entrepriseBrute, closer) {
  if (!supabase) throw new Error('REDACTION_UNAVAILABLE: Supabase non configuré');
  const entreprise = stripLeadingArticles(entrepriseBrute);
  const { data, error } = await supabase
    .from('prospects')
    .select('id, snapss_id, nom_entreprise, nom_contact, secteur, telephone')
    .not('nom_entreprise', 'is', null);
  if (error) throw new Error(`REDACTION_SELECT_FAILED: ${error.message}`);

  // Scope multi-closer : ne garder que les leads du snapshot live DU closer (fail-closed).
  const snap = getLiveSnapshot(closer && closer.numero);
  const liveIds = snap && snap.ids;
  const rows = (data || []).filter((p) => liveIds && p.snapss_id && liveIds.has(p.snapss_id));

  const scored = [];
  for (const p of rows) {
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

// Nom du closer (signature) : getCloserName de ./client — GET /me, cache 1 h, jamais en dur.

/** "code_promo" → "promo" pour les messages à Arthur. */
function displayType(type) {
  return type === 'code_promo' ? 'promo' : type;
}

/**
 * Génère le brouillon pour un prospect résolu et construit la réponse WhatsApp.
 * Sans appel analysé : brouillon quand même, mais signalé, et le prompt interdit
 * toute référence à une discussion passée (pas de resume_factuel fictif).
 * @param {Object} [options] - { plans_forces:number[], instruction_additionnelle, retouches:string[] } extraits de la commande.
 *   plans_forces remplace le plan déduit pour CETTE génération (rien en base) ; 2+ → multi-paliers.
 *   retouches = remarques successives du closer sur un brouillon précédent.
 * Renvoie DEUX messages séparés : `reply` (le brouillon propre, sans le lien) et
 * `linkMessage` (le lien wa.me seul, ou null si pas de numéro), à envoyer l'un après l'autre.
 * @returns {Promise<{reply:string, linkMessage:string|null, ok:boolean, draft:string|null}>}
 */
async function buildDraftReply(type, prospect, options = {}) {
  const closerName = await getCloserName(options.apiKey); // signature sous la clé DU closer (repli env)
  const analysis = await getLatestAnalysis(prospect.id);
  const lead = { nom: prospect.nom_contact, entreprise: prospect.nom_entreprise, secteur: prospect.secteur };
  const plansForces = Array.isArray(options.plans_forces) ? options.plans_forces : [];

  const generer = type === 'code_promo' ? genererCodePromo : genererRecap;
  const draft = await generer(analysis || {}, lead, closerName, {
    plansForces,
    instructionAdditionnelle: options.instruction_additionnelle || null,
    retouches: Array.isArray(options.retouches) ? options.retouches : [],
    annuel: !!options.annuel, // tarif annuel UNIQUEMENT sur demande explicite du closer
  });
  if (!draft) return { reply: '⚠️ La génération du brouillon a échoué (voir logs). Réessaie.', linkMessage: null, ok: false, draft: null };

  const notes = [];
  if (!analysis) notes.push('⚠️ Aucun appel analysé pour ce lead : brouillon sans contexte d\'appel.');
  if (plansForces.length === 1) notes.push(`Plan forcé par ta commande : ${plansForces[0]} € (rien n'est écrit en base).`);
  else if (plansForces.length > 1) notes.push(`Offres présentées : ${plansForces.join(' / ')} € (rien n'est écrit en base).`);
  if (options.annuel) notes.push('Tarif ANNUEL présenté (engagement à l\'année), comme demandé.');

  // Lien wa.me COMPLET et direct (n'envoie rien : Arthur clique et valide l'envoi lui-même).
  // On n'utilise PLUS le shortener maison (/w/<code>) : il ajoutait une page web intermédiaire
  // qui cassait la fluidité. wa.me/<num>?text=<message encodé> ouvre la conversation directement,
  // message pré-rempli, sans page de choix. (La route /w/<code> et la table short_links restent en
  // place mais inutilisées ici, au cas où on revienne plus tard à un vrai bouton natif.)
  // Envoyé dans un SECOND message pour ne pas polluer le texte du brouillon avec l'URL.
  const lien = waLink(prospect.telephone, draft);
  let linkMessage = null;
  if (lien) {
    const prenom = prospect.nom_contact ? String(prospect.nom_contact).split(/\s+/)[0] : 'le prospect';
    linkMessage = `🔗 Lien direct pour envoyer à ${prenom} :\n${lien}`;
  } else {
    notes.push('ℹ️ Pas de numéro pour ce lead, lien wa.me indisponible.');
  }

  const suffixe = notes.length ? `\n\n${notes.join('\n')}` : '';
  const reply = `📝 Brouillon ${displayType(type)} pour ${label(prospect)} :\n\n${draft}${suffixe}\n\nTu peux me demander des retouches (ex : « tutoie », « plus court », « ajoute … », « termine par … ») ou dire « c'est bon ». Rien ne part automatiquement.`;
  return { reply, linkMessage, ok: true, draft };
}

/**
 * Génère un brouillon, l'envoie, et arme l'état de retouche si la génération a réussi
 * (le prochain message d'Arthur sera interprété comme une retouche à appliquer).
 */
async function generateAndSend(from, type, prospect, options = {}) {
  let result;
  try {
    result = await buildDraftReply(type, prospect, options);
  } catch (err) {
    console.error(`[redaction-command] Génération failed: ${err.message}`);
    await sendTextMessage(from, `⚠️ Impossible de générer le brouillon : ${err.message}`).catch(() => {});
    return;
  }
  await sendTextMessage(from, result.reply).catch(() => {});
  if (!result.ok) return;
  // Le lien wa.me part dans un SECOND message, juste après le brouillon.
  if (result.linkMessage) await sendTextMessage(from, result.linkMessage).catch(() => {});

  // Boucle de retouche : on garde le contexte pour régénérer sur remarque d'Arthur.
  const session = await getSession(from);
  delete session.pending_call; // au cas où on a préempté une confirmation post-appel
  session.state = 'attente_retouche_redaction';
  session.pending_retouche = {
    type,
    prospect: { id: prospect.id, snapss_id: prospect.snapss_id, nom_entreprise: prospect.nom_entreprise, nom_contact: prospect.nom_contact, secteur: prospect.secteur, telephone: prospect.telephone },
    plans_forces: Array.isArray(options.plans_forces) ? options.plans_forces : [],
    instruction_additionnelle: options.instruction_additionnelle || null,
    retouches: Array.isArray(options.retouches) ? options.retouches.slice() : [],
    annuel: !!options.annuel,
    draft: result.draft || null, // base de la PASSE DE RÉÉCRITURE (retouche.js) — le dernier texte
    created_at: Date.now(),
  };
  await saveSession(from, session);
}

/**
 * Point d'entrée texte : commande en langage naturel commençant par recap|promo.
 * Ex. « recap de l'offre à 29 pour magali cafe du centre », « promo Cameron QC Barber ».
 * @returns {Promise<boolean>} true si le texte était une commande recap/promo (gérée)
 */
async function handleRedactionCommand(from, text) {
  const cleaned = (text || '').trim();
  if (!TRIGGER_RE.test(cleaned)) return false;

  // MULTI-CLOSER : le recap se génère sur les leads DU closer et se signe de SON nom.
  // Numéro inconnu → refus clair (Décision 3 strict), aucune génération.
  const { closer } = await resolveCloser(from);
  if (!closer) { await sendTextMessage(from, UNKNOWN_MSG).catch(() => {}); return true; }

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
    resolution = await resolveLead(intent.nom, intent.entreprise, closer);
    // Snapshot du closer peut être vide/périmé hors sprint → une resync sous SA clé puis retry.
    if (resolution.status === 'none') {
      try { await syncLeads(closer); resolution = await resolveLead(intent.nom, intent.entreprise, closer); }
      catch (e) { console.warn('[redaction-command] resync KO:', e.message); }
    }
  } catch (err) {
    console.error(`[redaction-command] Résolution failed: ${err.message}`);
    await sendTextMessage(from, '⚠️ Recherche du lead impossible (voir logs). Réessaie.').catch(() => {});
    return true;
  }

  const options = {
    plans_forces: intent.plans_forces,
    instruction_additionnelle: intent.instruction_additionnelle,
    // Annuel = demande EXPLICITE uniquement ("intéressé par l'annuel", ou prix annuel 29/49/89/499 cité).
    annuel: annuelDemande(cleaned),
    apiKey: closer.apiKey,
  };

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
  // Une nouvelle commande recap/promo REMPLACE toute confirmation/retouche en cours
  // (y compris une confirmation de CR post-appel, qu'on abandonne alors proprement).
  const session = await getSession(from);
  const REMPLACABLES = ['idle', 'attente_redaction', 'attente_retouche_redaction', 'attente_confirmation_lead'];
  if (session.state && !REMPLACABLES.includes(session.state)) {
    await sendTextMessage(from, 'Tu as une action en cours. Termine-la (ou réponds « non »), puis relance la commande.').catch(() => {});
    return true;
  }
  delete session.pending_retouche;
  delete session.pending_call; // abandonne une confirmation de CR post-appel avalée
  session.state = 'attente_redaction';
  session.pending_redaction = {
    type: intent.type,
    plans_forces: intent.plans_forces,
    instruction_additionnelle: intent.instruction_additionnelle,
    mode: resolution.status === 'propose' ? 'confirm' : 'choose',
    candidates: resolution.matches.map((p) => ({ id: p.id, snapss_id: p.snapss_id, nom_entreprise: p.nom_entreprise, nom_contact: p.nom_contact, secteur: p.secteur, telephone: p.telephone })),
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
    // Rejet du lead proposé : en mode "choose" il reste peut-être d'autres candidats,
    // sinon on sort proprement (jamais de boucle). Le closer reformule s'il veut.
    await reset();
    const msg = pending.mode === 'choose'
      ? 'OK, aucun de ces leads. Reformule ta commande (nom + entreprise) et je réessaie. Rien n\'a été généré.'
      : 'OK, ce n\'est pas le bon lead. Reformule ta commande (nom + entreprise) et je réessaie. Rien n\'a été généré.';
    await sendTextMessage(from, msg).catch(() => {});
    return true;
  }

  // Re-résolution du closer depuis `from` (clé jamais stockée en session) → signe sous SA clé.
  const { closer } = await resolveCloser(from);
  const options = { plans_forces: pending.plans_forces, instruction_additionnelle: pending.instruction_additionnelle, apiKey: closer && closer.apiKey };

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

/**
 * Retouche du dernier brouillon (état attente_retouche_redaction). Message d'Arthur :
 *  - approbation seule ("c'est bon", "parfait") → on sort de la boucle ;
 *  - sinon = remarque de retouche → on l'ajoute et on régénère le brouillon.
 * Une nouvelle commande recap/promo est gérée AILLEURS (handleRedactionCommand passe avant).
 * @returns {Promise<boolean>} true si géré
 */
// Verrou anti-réentrance : deux retouches en rafale liraient le MÊME draft et produiraient deux
// réécritures concurrentes (le draft persisté pourrait diverger du dernier texte affiché).
const _retoucheInFlight = new Set();

async function handleRedactionRetouche(from, text) {
  const session = await getSession(from);
  if (session.state !== 'attente_retouche_redaction' || !session.pending_retouche) return false;
  if (_retoucheInFlight.has(from)) {
    await sendTextMessage(from, '⏳ Je traite encore ta retouche précédente — renvoie celle-ci juste après le brouillon.').catch(() => {});
    return true;
  }
  _retoucheInFlight.add(from);
  try { return await handleRedactionRetoucheInner(from, session, text); }
  finally { _retoucheInFlight.delete(from); }
}

async function handleRedactionRetoucheInner(from, session, text) {

  const pending = session.pending_retouche;
  const t = (text || '').trim();

  if (!pending.created_at || Date.now() - pending.created_at > PENDING_TTL_MS) {
    session.state = 'idle';
    delete session.pending_retouche;
    await saveSession(from, session);
    return false; // périmé → laisse le message suivre le routing normal
  }

  // Approbation seule → fin de boucle (pas d'envoi auto : Arthur envoie lui-même).
  if (APPROVE_RE.test(t)) {
    session.state = 'idle';
    delete session.pending_retouche;
    await saveSession(from, session);
    await sendTextMessage(from, 'Parfait, le brouillon est prêt. Copie-le et envoie-le quand tu veux.').catch(() => {});
    return true;
  }

  if (!t) return true; // message vide, on ne fait rien

  // Sinon : c'est une retouche. On l'empile et on régénère.
  pending.retouches = Array.isArray(pending.retouches) ? pending.retouches : [];
  pending.retouches.push(t);
  pending.created_at = Date.now(); // l'interaction garde la boucle fraîche
  session.pending_retouche = pending;
  await saveSession(from, session);

  await sendTextMessage(from, 'Je réécris avec ta remarque…').catch(() => {});
  // Re-résolution du closer depuis `from` (clé jamais stockée en session) → signe sous SA clé.
  const { closer } = await resolveCloser(from);

  // PASSE DE RÉÉCRITURE (retouche.js) : l'instruction s'applique sur le DERNIER texte, jamais
  // de retour à la template. Repli sur l'ancienne régénération si aucun texte en session
  // (session d'avant déploiement, ou génération initiale KO).
  if (pending.draft) {
    const { reecrireBrouillon, messageEchec } = require('./retouche');
    let nom = closer && closer.nom;
    try { nom = await getCloserName(closer && closer.apiKey); } catch { /* repli closers.nom */ }
    const r = await reecrireBrouillon(pending.draft, t, nom);
    if (!r.ok) { await sendTextMessage(from, messageEchec(r.raison)).catch(() => {}); return true; }
    // Envoi d'abord, persistance ensuite : le draft en session ne doit JAMAIS diverger du dernier
    // texte que le closer a VU (un envoi Meta KO ne doit pas déplacer la base des retouches).
    const envoye = await sendTextMessage(from, r.texte).then(() => true, () => false);
    if (!envoye) { console.warn('[redaction-command] envoi retouche KO — draft non persisté'); return true; }
    const fresh = await getSession(from);
    if (fresh.state !== 'attente_retouche_redaction' || !fresh.pending_retouche) {
      await sendTextMessage(from, 'La boucle de retouche est terminée entre-temps, modification non appliquée.').catch(() => {});
      return true;
    }
    fresh.pending_retouche = { ...fresh.pending_retouche, draft: r.texte, created_at: Date.now() };
    await saveSession(from, fresh);
    const lien = waLink(pending.prospect && pending.prospect.telephone, r.texte);
    if (lien) {
      const prenom = pending.prospect && pending.prospect.nom_contact ? String(pending.prospect.nom_contact).split(/\s+/)[0] : 'le prospect';
      await sendTextMessage(from, `🔗 Lien direct pour envoyer à ${prenom} :\n${lien}`).catch(() => {});
    }
    await sendTextMessage(from, 'Autre retouche ? Sinon « c\'est bon ». Rien ne part automatiquement.').catch(() => {});
    return true;
  }

  // generateAndSend ré-arme l'état de retouche (avec la liste de retouches à jour).
  await generateAndSend(from, pending.type, pending.prospect, {
    plans_forces: pending.plans_forces,
    instruction_additionnelle: pending.instruction_additionnelle,
    retouches: pending.retouches,
    annuel: !!pending.annuel,
    apiKey: closer && closer.apiKey,
  });
  return true;
}

module.exports = { handleRedactionCommand, handleRedactionReply, handleRedactionRetouche, extractIntent, resolveLead, buildDraftReply, getLatestAnalysis, normalizePhone, waLink, annuelDemande, plansMentioned };
