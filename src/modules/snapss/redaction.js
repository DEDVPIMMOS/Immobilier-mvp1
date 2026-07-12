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

// Prix mensuel dicté (UN seul plan) → plan du catalogue. 59 € existe en lite ET en
// app : app seulement si l'analyse dit que le prospect a amené le sujet (offre_suggeree).
const PLANS_FORCABLES = {
  35: () => ['lite', 'start'],
  59: (a) => (a.offre_suggeree === 'app_complete' ? ['app', 'plus'] : ['lite', 'plus']),
  107: () => ['app', 'enterprise'],
  599: () => ['app', 'ultimate'],
};

// Mode MULTI-PALIERS (plusieurs plans cités) : chaque prix à son palier naturel,
// app dès 59 € — le closer présente une gamme, la question lite-vs-app ne se pose plus.
const MULTI_PLAN_MAP = {
  35: ['lite', 'start'],
  59: ['app', 'plus'],
  107: ['app', 'enterprise'],
  599: ['app', 'ultimate'],
};

// Paliers réels du catalogue. snapPalier() rabat un prix dicté approximatif sur le palier le
// plus proche, MAIS seulement s'il en est vraiment proche (tolérance 15 €) : "l'offre à 50/60"
// → 59, tandis qu'un plan_mentionne aberrant ("200 couverts" mal extrait, 1000…) → null (on ne
// devine JAMAIS un plan hors gamme, cohérent avec le chemin commande qui exige un palier exact).
const PALIERS = [35, 59, 107, 599];
function snapPalier(prix) {
  if (!Number.isFinite(prix) || prix <= 0) return null;
  const nearest = PALIERS.reduce((best, p) => (Math.abs(p - prix) < Math.abs(best - prix) ? p : best), PALIERS[0]);
  return Math.abs(nearest - prix) <= 15 ? nearest : null;
}
// Palier cité dans une note libre : on EXIGE un mot d'offre juste avant le nombre
// ("offre à 59", "pack 107", "plan à 35"). Sans ce contexte, un "35 rue", "59 ans", un numéro
// de téléphone ou le département 59 seraient pris à tort pour un prix (bug revue C1).
const PRIX_RE = /\b(?:offre|plan|pack|forfait|formule|abonnement|tarif|prix)\b.{0,20}?\b(35|59|107|599)\b/i;

/**
 * Plan évoqué AVEC ce prospect, pour ne pas retomber sur le 35 par défaut quand un prix
 * précis a été discuté. Ordre de fiabilité :
 *  1. plan_mentionne (champ structuré extrait du vocal) → rabattu sur le palier proche, sinon ignoré ;
 *  2. sinon un palier cité APRÈS un mot d'offre dans la note fondateurs / le résumé de l'appel
 *     (leads analysés avant l'existence de plan_mentionne).
 * @returns {number|null} un palier (35|59|107|599) ou null si aucun plan évoqué
 */
function planFromContext(a) {
  if (!a || typeof a !== 'object') return null;
  if (a.plan_mentionne != null) {
    const p = snapPalier(Number(a.plan_mentionne));
    if (p) return p;
  }
  const texte = `${a.note_fondateurs || ''} ${a.resume_factuel || ''}`;
  const m = texte.match(PRIX_RE);
  return m ? Number(m[1]) : null; // m[1] = palier déjà valide
}

/**
 * Offre unique à mentionner. Plan par défaut = lite start (35 €) ; on ne monte en
 * gamme que si l'analyse dit que le prospect a amené le sujet (offre_suggeree =
 * "app_complete"). planForce (35/59/107/599) remplace ce choix pour cette génération.
 */
function choisirOffre(callAnalysis, planForce) {
  if (planForce && PLANS_FORCABLES[planForce]) {
    const [type, plan] = PLANS_FORCABLES[planForce](callAnalysis);
    return formatOffre(type, catalog[type][plan]);
  }
  if (callAnalysis.offre_suggeree === 'app_complete') return formatOffre('app', catalog.app.plus);
  return formatOffre('lite', catalog.lite.start);
}

/**
 * Liste des offres à présenter. 0 ou 1 plan → une seule offre (logique choisirOffre).
 * 2+ plans dictés → mode multi-paliers : une offre par plan (ordre conservé, dédupliqué),
 * chaque plan à son palier naturel (app dès 59 €).
 * @param {number[]} plansForces
 * @returns {Array<{type,libelle,inclus}>}
 */
function choisirOffres(callAnalysis, plansForces) {
  const plans = Array.isArray(plansForces) ? plansForces.filter((p) => MULTI_PLAN_MAP[p]) : [];
  if (plans.length <= 1) return [choisirOffre(callAnalysis, plans[0])];
  const seen = new Set();
  const offres = [];
  for (const p of plans) {
    if (seen.has(p)) continue;
    seen.add(p);
    const [type, plan] = MULTI_PLAN_MAP[p];
    offres.push(formatOffre(type, catalog[type][plan]));
  }
  return offres;
}

function buildSystemPrompt(type, closerName, offres, retouches) {
  const multi = offres.length > 1;
  const hasApp = offres.some((o) => o.type === 'app');

  let consigneType;
  if (type === 'code_promo') {
    consigneType = `Objectif du message : proposer au prospect de passer à l'action avec l'essai gratuit (${catalog.essaiGratuit}) et UN levier promo fourni dans les données. L'urgence se dit toujours "aujourd'hui", jamais "ce mois-ci" ni "pour ce mois". Ancre le message dans le CONTEXTE DE L'APPEL fourni : rebondis sur UN élément concret que CE prospect a dit ou vécu (son frein, sa situation), jamais une formulation générique du plan ("améliorer votre système de fidélité" est interdit si le contexte donne plus précis).`;
  } else if (multi) {
    consigneType = 'Objectif du message : récapituler au prospect les offres vues comme des OPTIONS, de la plus simple à la plus complète (présente-les toutes, avec leur prix et ce qui les distingue), factuel et engageant, ancré dans le CONTEXTE DE L\'APPEL fourni.';
  } else {
    consigneType = 'Objectif du message : récapituler au prospect ce qui a été vu ensemble (offre, inclus, prochaine étape convenue), factuel et engageant, ancré dans le CONTEXTE DE L\'APPEL fourni.';
  }

  let consigneApp;
  if (multi) {
    consigneApp = hasApp
      ? 'Les offres vont de la lite (sans app) aux offres app. L\'application dédiée n\'est incluse QUE dans les offres app (à partir de 59 €) : ne l\'attribue JAMAIS à l\'offre lite. Tu peux citer UNE fonctionnalité app pour illustrer les offres app.'
      : 'Ce sont des offres lite : ne mentionne JAMAIS l\'app dédiée ni ses fonctionnalités.';
  } else if (hasApp) {
    consigneApp = 'L\'offre est une offre app : tu peux mentionner UNE fonctionnalité app fournie dans les données si elle sert l\'angle.';
  } else {
    consigneApp = 'L\'offre est une offre lite : ne mentionne JAMAIS l\'app dédiée ni ses fonctionnalités (géoloc, campagnes, jeux, espace membre).';
  }

  // Le contenu chiffré se traite différemment selon plan unique vs comparaison de plans.
  const bulletMecanisme = multi
    ? '- MÉCANISME : explique le mécanisme réel en NOMMANT le flyer — Snapss te fournit un flyer personnalisé à ton enseigne avec un QR code ; le client le scanne (par exemple en caisse), sa carte de fidélité se met directement dans son Wallet (Apple ou Google) sans rien installer ; il cumule à chaque passage, et toi tu récupères son contact. (Le contenu chiffré est régi par la règle MONTÉE EN GAMME ci-dessous, pas ici.)'
    : '- MÉCANISME + CHIFFRES, toujours LES DEUX intégrés dans la phrase (jamais en liste à puces) : (a) explique le mécanisme réel en NOMMANT le flyer — Snapss te fournit un flyer personnalisé à ton enseigne avec un QR code ; le client le scanne (par exemple en caisse), sa carte de fidélité se met directement dans son Wallet (Apple ou Google) sans rien installer ; il cumule à chaque passage, et toi tu récupères son contact. (b) donne le CONTENU CHIFFRÉ du plan EN CLAIR : combien de cartes et combien de notifications par mois le prospect obtient pour son prix (ex. pour le lite à 35 € : "t\'as 65 cartes et 500 notifications par mois"). Le mécanisme sans les chiffres est incomplet ; les chiffres sans le mécanisme sont secs. Utilise les nombres FOURNIS dans les données, n\'en invente aucun.';

  // Cas comparaison de plans : montée en gamme lisible, pas un dump de specs.
  const blocMontee = multi ? `
- MONTÉE EN GAMME (plusieurs plans présentés) — règle SPÉCIALE qui remplace le réflexe "lister les specs" : ne liste JAMAIS toutes les specs de chaque plan (ça fait fiche technique illisible). À chaque palier, dis SEULEMENT ce que le prospect DÉBLOQUE en plus par rapport au précédent, et pourquoi ça vaut le coup.
- Le lite (35 €) = la BASE : la carte de fidélité dans le Wallet + les notifications push, 65 cartes. C'est le point de départ.
- L'offre app (59 €) = ce qui change VRAIMENT : l'application dédiée à l'image de ton commerce avec les campagnes marketing, et tu montes à 115 cartes. C'est ÇA l'argument (l'app + les campagnes + le volume qui grimpe), pas une liste de quotas. Le setup de 300 € une fois se mentionne mais DISCRÈTEMENT.
- Le palier au-dessus (107 €) = deux fois plus de campagnes (10 au lieu de 5) et tu passes à 235 cartes, pour un commerce qui veut pousser plus fort.
- Le VOLUME DE CARTES se dit à chaque palier, mais formulé comme une PROGRESSION ("tu montes à 115", "tu passes à 235") : un bénéfice de la montée, jamais une caractéristique sèche isolée. Cartes et campagnes sont les DEUX chiffres qui portent la montée en gamme.
- Les notifications push restent SECONDAIRES dans la comparaison : ne détaille PAS 500 / 2000 / 5000. Les chiffres fins d'un plan (notifs, scanners) ne se donnent QUE si le prospect choisit CE plan, pas dans la comparaison des trois. La comparaison reste sur ce que chaque palier APPORTE.
- Un éventuel cadeau ne se mentionne QUE s'il t'est fourni dans les données : alors une seule fois, comme un geste personnel et global ("je m'arrange pour te faire un petit plus pour te lancer"), jamais un par palier. Si aucun cadeau n'est fourni, n'en invente pas.` : '';

  // Exigences de FOND propres au récap : registre, mécanisme, illustration, rythme, fin sèche.
  const exigencesRecap = type === 'recap' ? `

Exigences de FOND pour un récap (obligatoires, c'est ce qui fait la différence avec un message plat) :
- REGISTRE : TUTOIE le prospect par DÉFAUT — ce sont des commerces de proximité (restaurant, bar, bar à chicha, barbier, coiffeur, prothésiste ongulaire, food truck, salle de sport, boutique…). Emploie le "tu" direct, comme entre pros qui se sont bien entendus au téléphone. Ne passe au vouvoiement QUE si le CONTEXTE DE L'APPEL indique explicitement un registre formel. Bannis le "vous pourrez / nous vous offrons" corporate qui met de la distance.
- OUVERTURE : après "Bonjour [prénom], c'est ${closerName} de chez Snapss", entre DIRECTEMENT dans le concret. INTERDIT toute phrase d'échauffement vide avant le sujet : "on a bien discuté de", "suite à notre échange", "comme on en a parlé", "merci pour ton temps". Ouvre comme "voilà le récap de ce qu'on s'est dit pour ton [commerce]", puis enchaîne direct sur le fonctionnement.
${bulletMecanisme}
- ILLUSTRE l'usage des notifications avec 1 ou 2 exemples CONCRETS, inventés pour CE commerce précis (déduis le type de commerce du nom de l'entreprise et du secteur fournis). Au moins un exemple formulé comme un vrai message que le commerçant enverrait à ses clients. Esprit : un garage → "-20% sur la révision avant l'hiver" ; une prothésiste ongulaire → "ton vernis commence à dater, on te remet à neuf ?" ; un bar à chicha → "soirée narguilé jeudi, réserve ta table".
- TRADUIS chaque avantage en bénéfice concret, jamais en caractéristique brute. Au lieu de "notification lue à 90%", écris le bénéfice : "tu relances tes clients direct sur leur écran verrouillé, et 9 sur 10 l'ouvrent".
- RYTHME : des phrases COURTES qui rebondissent. INTERDIT d'enchaîner de longues phrases reliées par "puisque", "ce qui vous permettra", "de manière à", "ainsi". Coupe. Esprit : "Le SMS, tu le payais à l'unité. La notif, c'est compris."
- TERMINE SEC : la DERNIÈRE phrase est COURTE et nette = un créneau précis + une action (esprit : "on se cale demain 10h30 et on boucle ça"). Jamais une phrase bancale qui traîne. AUCUNE formule creuse : interdits "je me réjouis d'avance", "j'ai hâte de vous voir", "au plaisir de collaborer", "ravi de".${blocMontee}` : '';

  const budgetPhrases = (multi || type === 'recap') ? '5 à 8 phrases maximum' : '4 à 6 phrases maximum';

  return `Tu es l'assistant de rédaction de ${closerName}, commercial chez Snapss (programme de fidélité digitale pour les commerces). Tu rédiges un BROUILLON de message WhatsApp destiné au prospect, envoyé depuis le numéro de ${closerName}, qui le relira avant envoi.

${consigneType}
${consigneApp}${exigencesRecap}

Règles de style, toutes obligatoires :
- Français naturel, chaleureux et professionnel. ${budgetPhrases}. Texte fluide, aucune liste à puces, aucun emoji.
- PRIX EXPLICITE : écris TOUJOURS le montant mensuel du/des plan(s) présenté(s) en toutes lettres (ex. "59 € par mois", "l'offre à 59 €"). N'écris JAMAIS seulement "l'offre lite", "cette offre" ou "notre formule" sans le prix : le prospect doit lire le montant à côté du contenu.
- CADEAU / GESTE COMMERCIAL — s'applique UNIQUEMENT à un cadeau réellement fourni (donnée LEVIER PROMO, ou consigne explicite du closer : cartes offertes, semaine ou mois offert, remise), JAMAIS au contenu normal du plan. Présente ce cadeau comme un GESTE que TU fais personnellement, et rattache-le TOUJOURS à un motif sobre ("pour te lancer", "pour démarrer", "pour bien commencer") — jamais un "je t'ajoute X cartes" sec, sans raison. Formule "je m'arrange pour t'offrir X pour te lancer", "je te mets une semaine cadeau pour démarrer". Pas comme un dû ("tu as droit à", "c'est inclus d'office"). Reprends son chiffre TEL QU'IL T'EST DONNÉ ; n'invente JAMAIS un cadeau ni son montant : si aucun cadeau n'est fourni dans les données, n'en mentionne AUCUN. Reste SOBRE : interdit d'en rajouter ("exceptionnellement", "rien que pour toi", "offre unique", "juste pour toi"), aucune survente.
- NE CONFONDS PAS ce cadeau avec le CONTENU DU PLAN : les cartes et notifications que le plan fournit pour son prix (ex. "65 cartes et 500 notifications par mois") sont ce que le plan comprend — ça se dit normalement et TOUJOURS, ce n'est pas un cadeau et il ne faut pas le requalifier en geste offert.
- N'utilise jamais le caractère — dans ta réponse.
- Interdits : "Super", "Génial", "Top", "Chouette", "N'hésitez pas".
- Un seul chiffre clé STATISTIQUE maximum (taux de lecture, fréquence d'achat…) ; les prix et contenus des offres fournis ne comptent pas dans cette limite.
- N'invente rien : uniquement les prix, contenus d'offre et faits fournis dans les données.
- Commence par "Bonjour" suivi du prénom du prospect, et présente ${closerName} de chez Snapss si c'est un premier message écrit.
- Si un "AJOUT DEMANDÉ PAR LE CLOSER" figure dans les données, intègre-le fidèlement au message : c'est une consigne du closer, pas une option. Ne le recopie pas tel quel, reformule-le naturellement dans le fil du message.
- Termine par la signature "${closerName}" seule sur la dernière ligne.
${(retouches && retouches.length) ? `
RETOUCHES DEMANDÉES PAR LE CLOSER (PRIORITÉ ABSOLUE — applique-les TOUTES ; en cas de conflit elles priment sur les règles de style ci-dessus, sauf l'interdiction du caractère — et la signature) :
${retouches.map((r) => `- ${r}`).join('\n')}
` : ''}
Réponds UNIQUEMENT avec le texte du message, sans commentaire ni guillemets autour.`;
}

function buildUserPrompt(type, callAnalysis, lead, offres, instruction) {
  const lignes = [];
  lignes.push(`TYPE DE MESSAGE : ${type}`);
  const secteur = callAnalysis.secteur || lead.secteur;
  lignes.push(`PROSPECT : ${lead.nom || 'prénom inconnu'}${lead.entreprise ? ` (${lead.entreprise})` : ''}${secteur ? ` — secteur ${secteur}` : ''} → déduis le TYPE DE COMMERCE de ce nom et ce secteur pour adapter les exemples de notifications.`);
  if (offres.length === 1) {
    lignes.push(`OFFRE : ${offres[0].libelle} — inclus : ${offres[0].inclus}`);
  } else {
    lignes.push('OFFRES À PRÉSENTER (comme options, de la plus simple à la plus complète) :');
    offres.forEach((o) => lignes.push(`- ${o.libelle} — inclus : ${o.inclus}`));
  }
  lignes.push(`ESSAI GRATUIT : ${catalog.essaiGratuit}`);

  if (type === 'code_promo') {
    const levier = choisirLevierPromo(callAnalysis);
    lignes.push(`LEVIER PROMO (le seul autorisé) : ${levier.detail}`);
  }

  const argSecteur = catalog.argumentsParSecteur[SECTEUR_VERS_ARGUMENTS[callAnalysis.secteur || lead.secteur]];
  if (argSecteur && argSecteur.angle) lignes.push(`ANGLE SECTEUR : ${argSecteur.angle}`);

  if (offres.some((o) => o.type === 'app')) {
    lignes.push(`FONCTIONNALITÉS APP DISPONIBLES (uniquement pour les offres app) : ${catalog.fonctionnalitesApp.join(' ; ')}`);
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
 * @param {Object} [options] - { plansForces: number[], planForce: 35|59|107|599, instructionAdditionnelle: string, retouches: string[] }
 *   plansForces (liste) ou planForce (unique) remplace le plan déduit pour cette génération.
 *   2+ plans → présentation multi-paliers. instructionAdditionnelle = consigne libre du closer.
 *   retouches = remarques successives du closer sur un brouillon précédent (priment sur le style).
 * @returns {Promise<string|null>} texte du brouillon, ou null si échec
 */
async function genererBrouillon(type, callAnalysis, lead, closerName, options = {}) {
  if (!closerName || !closerName.trim()) {
    throw new Error('closerName requis : à résoudre depuis le closer_id lié à l\'appel, jamais de signature par défaut');
  }
  let plansForces = options.plansForces || (options.planForce ? [options.planForce] : []);
  // Aucun plan forcé par la commande → présenter LE plan évoqué avec ce prospect (pas le 35
  // par défaut) si l'analyse/la note en mentionne un. Un prix explicitement tapé par le closer
  // (plansForces non vide) reste prioritaire ; le 35 par défaut ne sert que si rien n'est évoqué.
  if (plansForces.length === 0) {
    const ctx = planFromContext(callAnalysis);
    if (ctx) plansForces = [ctx];
  }
  const offres = choisirOffres(callAnalysis || {}, plansForces);

  try {
    const response = await callGroq(
      [
        { role: 'system', content: buildSystemPrompt(type, closerName.trim(), offres, options.retouches) },
        { role: 'user', content: buildUserPrompt(type, callAnalysis || {}, lead || {}, offres, options.instructionAdditionnelle) },
      ],
      // max_tokens 1500 (pas 8000) : un brouillon fait ~300 tokens ; réserver 8000 sature
      // le quota tokens/min Groq (429 sur 70b, 413 sur 8b) dès qu'on enchaîne les générations.
      // Dérogation ASSUMÉE à la règle "MAX_TOKENS ≥ 8000" (qui vise l'analyse, gros JSON) —
      // ici un message court, aucune troncature possible avec 4× de marge.
      { temperature: 0.6, max_tokens: 1500, module: 'snapss-redaction', ...(options.model ? { model: options.model } : {}) },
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

module.exports = { genererCodePromo, genererRecap, choisirLevierPromo, choisirOffre, choisirOffres, planFromContext, snapPalier };
