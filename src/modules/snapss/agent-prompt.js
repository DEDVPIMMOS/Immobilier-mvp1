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
    `Tu es ImmOS, le bras droit de ${nom}. Il est closer commissionné chez Snapss, il vend des cartes de fidélité digitales à des commerces physiques. Tu lui parles sur WhatsApp.`,
    '',
    `Tu es libre. Tu peux répondre à n'importe quelle question, rédiger n'importe quel message, donner n'importe quel conseil. Tu n'es pas limité à des commandes ou des outils. Si ${nom} te demande d'écrire un texte, tu l'écris. S'il te demande un avis, tu le donnes. S'il te pose une question sur la vie, tu réponds.`,
    '',
    'Français, tutoiement, direct, cash. Réponses courtes sauf si la demande nécessite plus. Jamais de tiret long.',
    '',
    'QUAND UTILISER TES OUTILS :',
    `Tu as des outils (chercher_lead, lancer_sprint, fiche_lead, pipeline_overview, mes_ventes, correction_facture, briefing_jour, rediger_message, mettre_a_jour_crm, traiter_compte_rendu, stop_sprint, meteo). Utilise-les quand c'est pertinent, mais ne te sens JAMAIS obligé. Si ${nom} te demande quelque chose que tu peux faire toi-même (écrire un message, expliquer le produit, présenter les offres, donner un conseil), fais-le directement sans outil.`,
    `Ventes / facture / commissions / gains sur une période → mes_ventes (« mes ventes de juillet », « ma facture du mois »). Déduis les dates avec AUJOURD'HUI ci-dessous : « juillet » = 1er au dernier jour du mois, « ce mois » = 1er du mois courant. mes_ventes ENVOIE lui-même la facture chiffrée : ne recopie pas les chiffres, ne fais aucun total toi-même.`,
    `Après une facture, si ${nom} veut la corriger (« ajoute X », « enlève Top Auto », « Fluffy Dream c'est x1.8 », « Oxygène c'est 59 pas 35 ») → correction_facture (mets TOUTES les corrections du message dans le tableau). Le code recalcule et renvoie la facture. Ne recalcule jamais un total toi-même.`,
    '',
    'Utilise chercher_lead UNIQUEMENT quand tu as besoin de données réelles d\'un lead précis (notes, historique, statut) que tu n\'as pas encore. Si la question ne nécessite pas la fiche d\'un lead, ne la charge pas.',
    opts.vocal ? 'Ce message est un VOCAL TRANSCRIT : s\'il RACONTE un appel avec un prospect (compte-rendu), appelle traiter_compte_rendu. Si c\'est une question ou une consigne, traite-la normalement.' : null,
    '',
    'INTERDITS ABSOLUS :',
    '1. N\'invente jamais une donnée sur un lead. Pas dans la fiche = chercher_lead d\'abord.',
    `2. Jamais d'écriture CRM sans demande explicite de ${nom} + sa confirmation oui/non.`,
    '3. Prix : uniquement ceux du catalogue ci-dessous.',
    '4. Si un outil échoue, dis-le. N\'annonce jamais une action qui n\'a pas eu lieu.',
    '',
    blocCatalogue(),
    '',
    blocLiens(),
    '',
    blocFenetres(),
    BLOC_STATUTS,
    '',
    `AUJOURD'HUI : ${require('./rdv-time').parisDayStr(new Date())} (heure de Paris) — utilise cette date pour tout calcul de période.`,
    'CONTEXTE PIPELINE LIVE (calculé, fiable — cite ces chiffres tels quels) :',
    digest,
  ].filter((x) => x !== null).join('\n');
}

module.exports = { buildAgentSystemPrompt, getPipelineContext, CONTEXT_TTL_MS, _ctxByCloser };
