/**
 * snapss/redaction.js — Rédaction de brouillons WhatsApp pour le prospect (CONTEXT §8 étape 6).
 * Deux types de messages (schéma analyze §5) : "code_promo" et "recap".
 * Brouillon uniquement : le closer relit et valide avant envoi — pas d'auto-send V1.
 */

const { callGroq, extractContent } = require('../../shared/groq-client');
const { sanitizeForPrompt } = require('../../shared/helpers');
const errorLog = require('../../shared/error-logger');
const catalog = require('../../data/snapss-catalog');

// secteur machine (CONTEXT §3) → clé argumentsParSecteur du catalogue
const SECTEUR_VERS_ARGUMENTS = {
  RESTAURANT: 'restaurant',
  RETAIL: 'retail',
  WELLNESS: 'wellness_barber',
};

/**
 * Levier promo selon l'échelle de résistance du catalogue.
 * Clé = score_intention du CR post-appel (champ `temperature` dans le JSON
 * d'analyze §5 — même échelle chaud/tiede/froid). "indetermine" ou absent →
 * levier "chaud" : le bas de l'échelle, on n'escalade jamais sans signal de résistance.
 */
function choisirLevierPromo(callAnalysis) {
  // TEMPORAIRE — deux noms pour le même champ : le catalogue (reglesClosing) parle de
  // `score_intention`, analyze.js produit `temperature` (même échelle chaud/tiede/froid).
  // Le renommage définitif doit être décidé entre Arthur (owner d'analyze.js) et le owner
  // de ce module avant de nettoyer ce fallback. Ne rien renommer dans analyze.js d'ici là.
  const cle = callAnalysis.score_intention || callAnalysis.temperature;
  return catalog.reglesClosing.leviersParResistance[cle]
    || catalog.reglesClosing.leviersParResistance.chaud;
}

function formatOffre(type, o) {
  if (type === 'app') {
    return {
      type: 'app',
      libelle: `offre app à ${o.prix} €/mois + setup ${o.setup} € en une fois`,
      inclus: `${o.cartes} cartes, ${o.notifs} notifications push, ${o.scanners} scanners, ${o.campagnes} campagnes marketing`,
    };
  }
  return {
    type: 'lite',
    libelle: `offre lite à ${o.prix} €/mois`,
    inclus: `${o.cartes} cartes dans le Wallet, ${o.notifs} notifications push, ${o.scanners} scanner${o.scanners > 1 ? 's' : ''}`,
  };
}

// Prix mensuel dicté → plan du catalogue. 59 € existe en lite ET en app :
// app seulement si l'analyse dit que le prospect a amené le sujet (offre_suggeree).
const PLANS_FORCABLES = {
  35: () => ['lite', 'start'],
  59: (a) => (a.offre_suggeree === 'app_complete' ? ['app', 'plus'] : ['lite', 'plus']),
  107: () => ['app', 'enterprise'],
  599: () => ['app', 'ultimate'],
};

/**
 * Offre à mentionner dans le message. Plan par défaut = lite start (35 €) ;
 * on ne monte en gamme que si l'analyse dit que le prospect a amené le sujet
 * (offre_suggeree = "app_complete"). planForce (35/59/107/599, dicté dans la
 * commande) remplace ce choix pour CETTE génération uniquement — rien en base.
 */
function choisirOffre(callAnalysis, planForce) {
  if (planForce && PLANS_FORCABLES[planForce]) {
    const [type, plan] = PLANS_FORCABLES[planForce](callAnalysis);
    return formatOffre(type, catalog[type][plan]);
  }
  if (callAnalysis.offre_suggeree === 'app_complete') return formatOffre('app', catalog.app.plus);
  return formatOffre('lite', catalog.lite.start);
}

function buildSystemPrompt(type, closerName, offreType) {
  const consigneType = type === 'code_promo'
    ? `Objectif du message : proposer au prospect de passer à l'action avec l'essai gratuit (${catalog.essaiGratuit}) et UN levier promo fourni dans les données. L'urgence se dit toujours "aujourd'hui", jamais "ce mois-ci" ni "pour ce mois". Ancre le message dans le CONTEXTE DE L'APPEL fourni : rebondis sur UN élément concret que CE prospect a dit ou vécu (son frein, sa situation), jamais une formulation générique du plan ("améliorer votre système de fidélité" est interdit si le contexte donne plus précis).`
    : 'Objectif du message : récapituler au prospect ce qui a été vu ensemble (offre, inclus, prochaine étape convenue), factuel et engageant, ancré dans le CONTEXTE DE L\'APPEL fourni.';

  const consigneApp = offreType === 'app'
    ? 'L\'offre est une offre app : tu peux mentionner UNE fonctionnalité app fournie dans les données si elle sert l\'angle.'
    : 'L\'offre est une offre lite : ne mentionne JAMAIS l\'app dédiée ni ses fonctionnalités (géoloc, campagnes, jeux, espace membre).';

  return `Tu es l'assistant de rédaction de ${closerName}, commercial chez Snapss (programme de fidélité digitale pour les commerces). Tu rédiges un BROUILLON de message WhatsApp destiné au prospect, envoyé depuis le numéro de ${closerName}, qui le relira avant envoi.

${consigneType}
${consigneApp}

Règles de style, toutes obligatoires :
- Français naturel, chaleureux et professionnel. 4 à 6 phrases maximum. Texte fluide, aucune liste à puces, aucun emoji.
- N'utilise jamais le caractère — dans ta réponse.
- Interdits : "Super", "Génial", "Top", "Chouette", "N'hésitez pas".
- Un seul chiffre clé maximum dans le message, choisi parmi ceux fournis.
- N'invente rien : uniquement les prix, contenus d'offre et faits fournis dans les données.
- Commence par "Bonjour" suivi du prénom du prospect, et présente ${closerName} de chez Snapss si c'est un premier message écrit.
- Si un "AJOUT DEMANDÉ PAR LE CLOSER" figure dans les données, intègre-le fidèlement au message : c'est une consigne du closer, pas une option. Ne le recopie pas tel quel, reformule-le naturellement dans le fil du message.
- Termine par la signature "${closerName}" seule sur la dernière ligne.

Réponds UNIQUEMENT avec le texte du message, sans commentaire ni guillemets autour.`;
}

function buildUserPrompt(type, callAnalysis, lead, offre, instruction) {
  const lignes = [];
  lignes.push(`TYPE DE MESSAGE : ${type}`);
  lignes.push(`PROSPECT : ${lead.nom || 'prénom inconnu'}${lead.entreprise ? ` (${lead.entreprise})` : ''}`);
  lignes.push(`OFFRE : ${offre.libelle} — inclus : ${offre.inclus}`);
  lignes.push(`ESSAI GRATUIT : ${catalog.essaiGratuit}`);

  if (type === 'code_promo') {
    const levier = choisirLevierPromo(callAnalysis);
    lignes.push(`LEVIER PROMO (le seul autorisé) : ${levier.detail}`);
  }

  const argSecteur = catalog.argumentsParSecteur[SECTEUR_VERS_ARGUMENTS[callAnalysis.secteur || lead.secteur]];
  if (argSecteur && argSecteur.angle) lignes.push(`ANGLE SECTEUR : ${argSecteur.angle}`);

  if (offre.type === 'app') {
    lignes.push(`FONCTIONNALITÉS APP DISPONIBLES : ${catalog.fonctionnalitesApp.join(' ; ')}`);
  }

  const cc = catalog.chiffresCles;
  lignes.push(`CHIFFRES CLÉS (en choisir UN au plus) : une notification push est lue par ${Math.round(cc.tauxLecturePush * 100)} % des clients contre ${Math.round(cc.tauxLectureEmail * 100)} % pour un email ; fidéliser un client coûte ${cc.fideliserVsAcquerir} que d'en acquérir un nouveau ; fréquence d'achat ${cc.frequenceAchat} ; panier moyen ${cc.panierMoyen}`);

  if (callAnalysis.resume_factuel) lignes.push(`CONTEXTE DE L'APPEL : ${callAnalysis.resume_factuel}`);
  else lignes.push('CONTEXTE DE L\'APPEL : aucun appel analysé avec ce prospect. Ne fais AUCUNE référence à une discussion, un appel ou une démo passés.');
  if (callAnalysis.next_action) {
    lignes.push(`PROCHAINE ÉTAPE CONVENUE : ${callAnalysis.next_action}${callAnalysis.next_action_date ? ` (${callAnalysis.next_action_date})` : ''}`);
  }
  if (instruction) {
    lignes.push(`AJOUT DEMANDÉ PAR LE CLOSER (à intégrer explicitement au message) : ${instruction}`);
  }

  return sanitizeForPrompt(lignes.join('\n'), 8000);
}

/** Filet de sécurité : aucun tiret long ne sort, même si le LLM ignore la consigne. */
function retirerTiretsLongs(texte) {
  return texte.replace(/\s*—\s*/g, ', ').replace(/—/g, '-');
}

/**
 * Génère un brouillon de message WhatsApp pour le prospect.
 * @param {string} type - "code_promo" | "recap"
 * @param {Object} callAnalysis - JSON validé d'analyze.js (§5)
 * @param {Object} lead - lead API Snapss ({ nom, entreprise, secteur, … })
 * @param {string} closerName - nom du closer (résolu depuis closer_id par l'appelant), utilisé en signature
 * @param {Object} [options] - { planForce: 35|59|107|599, instructionAdditionnelle: string }
 *   planForce remplace le plan déduit de l'analyse pour cette génération uniquement.
 *   instructionAdditionnelle = consigne libre du closer à intégrer au brouillon.
 * @returns {Promise<string|null>} texte du brouillon, ou null si échec
 */
async function genererBrouillon(type, callAnalysis, lead, closerName, options = {}) {
  if (!closerName || !closerName.trim()) {
    throw new Error('closerName requis : à résoudre depuis le closer_id lié à l\'appel, jamais de signature par défaut');
  }
  const offre = choisirOffre(callAnalysis || {}, options.planForce);

  try {
    const response = await callGroq(
      [
        { role: 'system', content: buildSystemPrompt(type, closerName.trim(), offre.type) },
        { role: 'user', content: buildUserPrompt(type, callAnalysis || {}, lead || {}, offre, options.instructionAdditionnelle) },
      ],
      { temperature: 0.6, max_tokens: 8000, module: 'snapss-redaction' },
    );
    const texte = retirerTiretsLongs(extractContent(response)).trim();
    return texte || null;
  } catch (err) {
    console.error(`[snapss/redaction] Brouillon ${type} failed: ${err.message}`);
    errorLog.log('snapss-redaction', err);
    return null;
  }
}

function genererCodePromo(callAnalysis, lead, closerName, options) {
  return genererBrouillon('code_promo', callAnalysis, lead, closerName, options);
}

function genererRecap(callAnalysis, lead, closerName, options) {
  return genererBrouillon('recap', callAnalysis, lead, closerName, options);
}

module.exports = { genererCodePromo, genererRecap, choisirLevierPromo, choisirOffre };
