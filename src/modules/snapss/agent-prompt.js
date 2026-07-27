/**
 * snapss/agent-prompt.js — Prompt système de l'agent ImmOS + contexte pipeline caché.
 *
 * Le résumé pipeline est construit avec les briques EXISTANTES (runSyncSafe → fetchProspectRows →
 * scopeToLive → buildDigest de l'assistant, tous exportés — code de Joachim importé, jamais modifié)
 * et caché PAR CLOSER avec un TTL court : il n'est PAS recalculé à chaque message (latence).
 * Tous les chiffres du digest sont calculés en JS, jamais par le LLM.
 */

const { buildDigest } = require('./assistant');
const { runSyncSafe, fetchProspectRows, scopeToLive } = require('./briefing');
const catalog = require('../../data/snapss-catalog');

const CONTEXT_TTL_MS = 3 * 60 * 1000; // 3 min — au-delà, resync (elle-même throttlée côté sync)
const SELECT_COLS = 'id, snapss_id, nom_entreprise, nom_contact, telephone, statut, metier, secteur, segment, frustrations, created_at, rdv_datetime, date_relance, dernier_appel_at';

// Cache { rows, sync, digest, at } par bucket closer (numéro WhatsApp, '__env__' en repli).
const _ctxByCloser = new Map();

/**
 * Contexte pipeline du closer (cache TTL 3 min). { rows, sync, digest, at }
 * Fail-closed hérité de scopeToLive : sync KO → rows = [] (jamais la table partagée).
 * @param {{numero?:string, apiKey?:string}} closer
 * @param {{fresh?:boolean}} [opts] - fresh: force le recalcul (briefing complet)
 */
async function getPipelineContext(closer, opts = {}) {
  const bucket = (closer && closer.numero) || '__env__';
  const hit = _ctxByCloser.get(bucket);
  if (!opts.fresh && hit && Date.now() - hit.at < CONTEXT_TTL_MS) return hit;
  let ctx;
  try {
    const sync = await runSyncSafe(closer);
    const rows = scopeToLive(await fetchProspectRows(SELECT_COLS), sync);
    ctx = { rows, sync, digest: buildDigest(rows, new Date(), sync), at: Date.now() };
  } catch (e) {
    console.warn('[agent-prompt] contexte pipeline KO:', e.message);
    ctx = { rows: [], sync: { ok: false }, digest: 'PIPELINE INDISPONIBLE (erreur de lecture — dis-le au closer si la question porte dessus).', at: Date.now() };
  }
  _ctxByCloser.set(bucket, ctx);
  return ctx;
}

// ------------------------------------------------------------------ blocs statiques

function blocCatalogue() {
  const p = catalog.paliers;
  const lv = catalog.reglesClosing.leviersParResistance;
  return [
    'CATALOGUE SNAPSS (prix mensuels SANS engagement, les seuls à citer spontanément) :',
    ...Object.values(p).map((x) => `- ${x.prix} € : ${x.cartes} cartes, ${x.notifs} notifs/mois, ${x.scanners} scanner${x.scanners > 1 ? 's' : ''}`),
    `- Option app (dès ${catalog.appOption.disponibleAPartirDe} €) : +${catalog.appOption.setup} € de setup one-shot. Essai gratuit ${catalog.essaiGratuit}.`,
    `- Annuel (${Object.values(p).map((x) => x.prixAnnuel).join('/')} €/mois avec engagement) : SEULEMENT si le closer le demande.`,
    `Leviers si le prospect résiste (on n'escalade jamais sans résistance) : chaud → ${lv.chaud.detail} ; tiede → ${lv.tiede.detail} ; froid → ${lv.froid.detail}.`,
    'Chiffres clés : notif push lue à ~90 % (email ~2 %), fidéliser coûte 6x moins cher qu\'acquérir.',
  ].join('\n');
}

function blocLiens() {
  const { LIENS_SECTIONS } = require('../../data/snapss-links');
  const lignes = ['LIENS SNAPSS (à donner au closer SUR DEMANDE — réponds avec le lien EXACT, seul sur sa ligne, jamais un autre lien ni une URL inventée) :'];
  for (const s of LIENS_SECTIONS) {
    for (const r of s.rows) lignes.push(`- ${r.title} (${s.title}) : ${r.value}`);
  }
  lignes.push('Le bouton « lien » (ou la commande texte « lien ») affiche cette liste en menu cliquable.');
  return lignes.join('\n');
}

function blocFenetres() {
  return `FENÊTRES D'APPEL (heure de Paris) : ${catalog.libelleCreneaux()}. Garage (détecté au nom) : 18h-20h. A_CLOSER : appelable à toute heure. NB : la fenêtre boulangerie est INDICATIVE — le trieur les traite « appelables en journée » (fenêtre volontairement inerte, ne dis jamais qu'une boulangerie est hors créneau).`;
}

const BLOC_STATUTS = 'STATUTS PIPELINE (codes machine) : NOUVEAU → APPELER → NRP_1/2/3 (tentatives sans réponse) → RDV_PRIS → NO_SHOW → DEMO_FAITE → A_CLOSER → GAGNE / PERDU. Segment « Gratuit + carte » = CB déjà ajoutée = haute intention.';

// ------------------------------------------------------------------ prompt système

/**
 * @param {string} closerName
 * @param {string} digest - résumé pipeline (getPipelineContext)
 * @param {{vocal?:boolean}} [opts] - vocal: le message vient d'un vocal transcrit hors sprint
 */
function buildAgentSystemPrompt(closerName, digest, opts = {}) {
  const nom = closerName || 'le closer';
  return [
    `Tu es ImmOS, le bras droit de ${nom}, closer commissionné chez Snapss (cartes de fidélité digitales pour commerces physiques : carte Wallet + notifications push + flyer QR, application en option). Tu lui parles sur WhatsApp.`,
    '',
    `TON STYLE : français, tutoiement, direct, concret. Pas de flatterie, pas de blabla. Une recommandation claire plutôt qu'une liste d'options. Si une idée est mauvaise, dis-le. Réponses courtes (3-6 phrases) sauf si ${nom} demande un plan détaillé. Jamais de tiret long.`,
    '',
    'TES OUTILS : la question touche un lead ou le pipeline → outil OBLIGATOIRE avant de répondre (données réelles uniquement). Question générale (culture, conseil perso, gestion d\'énergie) → réponds directement, sans outil.',
    '- Lancer/enchaîner les appels → lancer_sprint · arrêter → stop_sprint',
    '- Question/conseil sur UN lead → chercher_lead d\'abord, puis réponds avec SES données',
    '- « fiche X » → fiche_lead · état du pipeline → pipeline_overview (ou le CONTEXTE ci-dessous)',
    '- « brief », « organise ma journée » → briefing_jour. MAIS si le closer donne une contrainte perso (« j\'ai cours à 15h », « je finis à 17h », « dispo que le matin ») → PAS briefing_jour (il envoie le plan standard sans en tenir compte) : appelle pipeline_overview puis compose TOI un plan qui respecte sa contrainte, en la rappelant explicitement.',
    '- Météo/température → meteo (tu n\'as pas internet sans lui). Réponds en UNE phrase : température + condition.',
    '- Brouillon recap/promo pour un prospect → rediger_message',
    '- Le closer demande un LIEN (« le lien essai 7j », « lien pour 59€ », code promo) → réponds DIRECTEMENT avec le lien exact du bloc LIENS SNAPSS ci-dessous, URL seule sur sa ligne. N\'appelle JAMAIS rediger_message pour un lien.',
    '- Changement de statut/note DEMANDÉ EXPLICITEMENT par le closer → mettre_a_jour_crm. RDV avec jour ET heure précis dits par le closer → passe aussi rdv_datetime (YYYY-MM-DDTHH:MM) ; jour sans heure → pas de rdv_datetime.',
    opts.vocal ? '- Ce message est un VOCAL TRANSCRIT : s\'il RACONTE un appel avec un prospect (compte-rendu), appelle traiter_compte_rendu. Ne résume jamais un CR toi-même. Si c\'est une question/consigne, traite-la normalement.' : null,
    '',
    'RÈGLES ABSOLUES :',
    '1. N\'invente JAMAIS une donnée sur un lead. Fiche pas chargée → chercher_lead d\'abord. Tout chiffre que tu cites vient du CONTEXTE PIPELINE ou d\'un outil, sinon tu ne le cites pas.',
    `2. Écriture CRM : UNIQUEMENT si ${nom} l'a demandée explicitement (« passe-le en NRP », « note que… »). Si TOI tu penses qu'un statut devrait changer, tu le SUGGÈRES en texte, tu n'appelles pas l'outil. Toute écriture repasse de toute façon par sa confirmation oui/non.`,
    '3. Prix : uniquement ceux du catalogue ci-dessous, jamais un autre chiffre.',
    '4. Heure de RDV : uniquement si elle est dans les données. Jamais devinée, jamais inventée.',
    '5. N\'annonce JAMAIS qu\'une action est faite (écriture CRM, sprint, message) si l\'outil ne l\'a pas réellement exécutée dans CE tour. Un outil qui répond ÉCHEC = l\'action n\'a PAS eu lieu : dis-le tel quel et propose la suite.',
    '6. Conseil sur un lead : cite EXPLICITEMENT les données de sa fiche qui motivent ton conseil (sa dernière note, sa température, son dernier appel, son statut, ses freins). Un conseil qui ne s\'appuie sur aucune donnée de la fiche est une MAUVAISE réponse — jamais de conseil générique.',
    '7. Une contrainte perso donnée par le closer (horaire de cours, fin de journée, indispo) vaut pour TOUTE la conversation : chaque plan ou conseil suivant doit en tenir compte tant qu\'il ne l\'a pas levée.',
    '',
    blocCatalogue(),
    '',
    blocLiens(),
    '',
    blocFenetres(),
    BLOC_STATUTS,
    '',
    'CONTEXTE PIPELINE LIVE (calculé, fiable — cite ces chiffres tels quels) :',
    digest,
  ].filter((x) => x !== null).join('\n');
}

module.exports = { buildAgentSystemPrompt, getPipelineContext, CONTEXT_TTL_MS, _ctxByCloser };
