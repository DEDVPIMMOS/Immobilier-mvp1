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

// Intention de retouche sur l'app, déterministe et RÉVERSIBLE. OFF = ne pas parler de l'app ;
// ON = au contraire la mettre en avant. Le DERNIER signal l'emporte (le closer peut se raviser
// dans la boucle : "pas d'app" puis "en fait remets l'app"). OFF est testé AVANT ON dans chaque
// retouche : une négation collée à l'app ("parle pas de l'app") prime sur le verbe voisin. Patterns
// PRÉCIS (négation adjacente à l'app, verbe de retrait, objection collée, ou "que du lite") pour
// éviter d'inverser une consigne qui contient un "pas" sans rapport ("mets l'app en avant, pas de blabla").
const _APP = 'app(?:li|lication)?';
const APP_OFF_RE = new RegExp(
  '\\b(?:pas|sans|aucune?|ni|plus)\\s+(?:besoin\\s+)?(?:de\\s+|d\'|l\'|la\\s+|le\\s+)*' + _APP + '\\b'
  + '|\\b(?:enl[èe]ve[rz]?|retire[rz]?|supprime[rz]?|vire[rz]?|oublie[rz]?|zappe[rz]?|laisse\\s+tomber)\\s+(?:l\'|la\\s+|le\\s+)?' + _APP + '\\b'
  + '|\\b' + _APP + '\\b[^.!?]{0,18}(?:pas\\s+int[ée]ress|inint[ée]ress|inutile|trop\\s+cher|plus\\s+tard|en\\s+moins|pas\\s+besoin|laisse\\s+indiff)'
  + '|(?:pas\\s+int[ée]ress\\w*|inint[ée]ress\\w*|inutile|trop\\s+cher|pas\\s+besoin)\\b[^.!?]{0,15}\\b' + _APP + '\\b'
  + '|\\b(?:que|juste|rien\\s+que|seulement|uniquement)\\s+(?:du\\s+|le\\s+|la\\s+|de\\s+la\\s+)?(?:lite|socle|carte)\\b',
  'i',
);
const APP_ON_RE = new RegExp(
  '\\b(?:remets?|remettre|rajoute[rz]?|ajoute[rz]?|garde[rz]?|insiste[rz]?|pousse[rz]?|met[st]?|mentionne[rz]?|pr[ée]sente[rz]?)\\b(?:\\s+\\w+){0,3}?\\s+(?:l\'|la\\s+|le\\s+)?' + _APP + '\\b'
  + '|\\b' + _APP + '\\b[^.!?]{0,15}(?:en\\s+avant|[àa]\\s+fond)',
  'i',
);
function retoucheAppIntent(retouches) {
  let intent = null; // null = défaut, 'off', 'on'
  if (Array.isArray(retouches)) {
    for (const r of retouches) {
      const s = String(r || '');
      if (APP_OFF_RE.test(s)) intent = 'off';
      else if (APP_ON_RE.test(s)) intent = 'on';
    }
  }
  return intent;
}

// Paliers réels du catalogue. snapPalier() rabat un prix dicté approximatif sur le palier le
// plus proche, MAIS seulement s'il en est vraiment proche (tolérance 15 €) : "l'offre à 50/60"
// → 59, tandis qu'un plan_mentionne aberrant ("200 couverts" mal extrait, 1000…) → null (on ne
// devine JAMAIS un plan hors gamme, cohérent avec le chemin commande qui exige un palier exact).
const PALIERS = [35, 59, 107, 599]; // prix MENSUELS sans engagement (le défaut présenté)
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
 * Données d'offre pour le prompt. Chaque palier est présenté en version LITE (le socle). L'app est
 * une OPTION séparée, proposée seulement si un palier atteint le seuil (59 €) ET qu'aucune retouche
 * ne demande de l'enlever.
 * TARIF : par défaut le prix MENSUEL sans engagement (35/59/107/599). `annuel` = true (demande
 * EXPLICITE du closer uniquement) → la mensualité avec engagement annuel (29/49/89/499). Le prix
 * annuel n'entre JAMAIS dans les données par défaut → le modèle ne peut pas le sortir spontanément.
 * @param {number[]} plansForces - paliers à présenter (vide → palier par défaut 35)
 * @param {boolean} appSuppressed - une retouche demande de ne pas parler de l'app
 * @param {boolean} [annuel] - présenter la mensualité avec engagement annuel
 * @returns {{ litePaliers: Array<{prix,cartes,notifs,scanners}>, appOption: {setup,features}|null, annuel: boolean }}
 */
function buildOffreData(plansForces, appSuppressed, annuel = false) {
  const demandes = (Array.isArray(plansForces) ? plansForces : []).filter((p) => catalog.paliers[p]);
  const paliers = demandes.length ? [...new Set(demandes)] : [catalog.reglesClosing.planParDefaut];
  const litePaliers = paliers.map((p) => {
    const pal = catalog.paliers[p];
    return { ...pal, prix: annuel && pal.prixAnnuel ? pal.prixAnnuel : pal.prix, prixMensuel: pal.prix };
  });
  // Seuil de l'option app sur le prix MENSUEL du palier (un 59 présenté à 49 annuel garde l'app).
  const maxPrix = litePaliers.reduce((m, p) => Math.max(m, p.prixMensuel), 0);
  const ao = catalog.appOption;
  const appOption = (!appSuppressed && maxPrix >= ao.disponibleAPartirDe)
    ? { setup: ao.setup, features: ao.featuresOption }
    : null;
  return { litePaliers, appOption, annuel: !!annuel };
}

function buildSystemPrompt(type, closerName, offreData, retouches) {
  const multi = offreData.litePaliers.length > 1;
  // L'app en OPTION ne se propose que dans un recap (pas dans un code_promo, qui est un push
  // essai gratuit + levier, sans détail de plan).
  const hasAppOption = type === 'recap' && !!offreData.appOption;

  let consigneType;
  if (type === 'code_promo') {
    consigneType = `Objectif du message : proposer au prospect de passer à l'action avec l'essai gratuit (${catalog.essaiGratuit}) et UN levier promo fourni dans les données. L'urgence se dit toujours "aujourd'hui", jamais "ce mois-ci" ni "pour ce mois". Ancre le message dans le CONTEXTE DE L'APPEL fourni : rebondis sur UN élément concret que CE prospect a dit ou vécu (son frein, sa situation), jamais une formulation générique du plan ("améliorer votre système de fidélité" est interdit si le contexte donne plus précis).`;
  } else if (multi) {
    consigneType = 'Objectif du message : récapituler au prospect les paliers vus comme des OPTIONS lite (du moins cher au plus complet, prix + volume), léger et engageant, ancré dans le CONTEXTE DE L\'APPEL fourni.';
  } else {
    consigneType = 'Objectif du message : récapituler au prospect ce qui a été vu ensemble (le socle lite, la prochaine étape convenue), léger et engageant, ancré dans le CONTEXTE DE L\'APPEL fourni.';
  }

  // MODÈLE PRODUIT : le corps du recap présente TOUJOURS le socle LITE. L'app est une OPTION,
  // jamais une caractéristique du palier. Ses features (géoloc, campagnes…) NÉCESSITENT l'app.
  const consigneFormule = hasAppOption
    ? 'FORMULE : le CORPS du recap présente le palier en version LITE UNIQUEMENT — carte de fidélité dans le Wallet, notifications push, flyer personnalisé avec QR code, scanner, et le volume du palier. Les features de l\'app (notifications géolocalisées, campagnes marketing, fidélité ou menu in-app, jeux) NE vont JAMAIS dans le corps. L\'app se propose SÉPARÉMENT, dans un court paragraphe d\'option placé à la fin (voir OPTION APP pour sa longueur et son contenu).'
    : 'FORMULE : version LITE STRICTE — carte Wallet + notifications push + flyer/QR + scanner + volume du palier, rien d\'autre. Ne mentionne JAMAIS l\'app ni AUCUNE de ses features (notifications géolocalisées, campagnes marketing, fidélité in-app, menu in-app, jeux), ni dans le corps, ni ailleurs, même pas en option.';

  const blocOptionApp = (type === 'recap' && hasAppOption) ? `
- OPTION APP (à placer APRÈS le corps lite et AVANT la clôture) : 2 à 3 phrases courtes (PAS une seule) présentant l'app comme une POSSIBILITÉ (jamais imposée) qui donnent une VRAIE image de ce qu'elle apporte. L'idée à faire passer : l'app c'est VOTRE VITRINE DIGITALE. Ancre-la d'abord sur "une appli à votre image, avec votre menu et vos actualités", PUIS ce qu'elle débloque : la fidélité visible directement dans l'app, les campagnes marketing (avis Google, follow Insta), les notifications géolocalisées. Langage concret, PAS une liste sèche de 2 features techniques — le prospect doit comprendre que c'est sa vitrine (menu, actus, fidélité, campagnes), pas juste "géoloc + campagnes". Mentionne le setup une fois (${offreData.appOption.setup} €), sauf si une retouche demande de ne pas le mettre. Reste clair sans surcharger (2-3 phrases max) ; aucun nombre de campagnes.` : '';

  const blocMulti = (type === 'recap' && multi) ? `
- PLUSIEURS PALIERS : présente-les comme des options lite (du moins cher au plus cher), une phrase courte chacun avec le prix et le volume ("à 59 €, vous avez 115 cartes ; à 107 €, vous montez à 235"). Ne compare PAS toutes les specs, juste le prix et le volume qui monte.` : '';

  // Modèles de référence sélectionnés selon programme_existant (donnée injectée par buildUserPrompt
  // via PROGRAMME DE FIDÉLITÉ ACTUEL DU PROSPECT). DÉCLIC et RETOUCHES priment sur le modèle : voir
  // ORDRE DE PRIORITÉ ci-dessous.
  const blocModeles = type === 'recap' ? `

MODÈLES DE RÉFÉRENCE
Trois modèles ci-dessous. Sélectionne celui qui correspond à la valeur de
PROGRAMME DE FIDÉLITÉ ACTUEL DU PROSPECT fournie dans les données.
Ce sont des MODÈLES, pas des textes à recopier : reprends leur structure,
leur angle d'attaque et leur ton, mais réécris le contenu pour CE prospect
à partir du CONTEXTE DE L'APPEL et de la NOTE DE L'APPEL. Ne recopie jamais
une phrase telle quelle si les données permettent quelque chose de plus précis.

[MODÈLE "aucun"] Angle : chaque nouveau client coûte cher à acquérir, l'enjeu
est de le faire revenir. Structure : rappel de cet enjeu, puis le mécanisme
(carte récupérée gratuitement dans le Wallet via QR code, points attribués en
quelques secondes depuis l'espace commerçant), puis ce qui se joue ENTRE DEUX
VISITES grâce aux notifications push, puis un exemple de notification adapté
au métier, puis l'offre.

[MODÈLE "papier"] Angle : sa carte récompense déjà ses clients, Snapss va plus
loin en faisant vivre le programme entre deux visites. Structure : reconnaître
ce qui existe déjà, puis la carte dans le Wallet via QR code qui supprime la
carte papier, puis les notifications push pour continuer à communiquer, puis
un exemple de notification adapté au métier, puis l'offre. Ne dénigre jamais
sa carte papier.

[MODÈLE "caisse"] Angle : sa caisse gère très bien la fidélité QUAND le client
revient, Snapss augmente les chances que cette visite ait lieu. Structure :
reconnaître que la caisse fait déjà bien son travail, poser la différence
d'approche, puis la carte dans le Wallet via QR code, puis les notifications
push et ce qu'elles permettent d'annoncer (nouveauté, offre limitée, happy
hour, récompense à venir), puis un exemple adapté au métier, puis l'offre.
Ne positionne JAMAIS Snapss comme un remplacement de sa caisse.

[MODÈLE "non_determine"] Aucun modèle ne s'applique. N'affirme RIEN sur ce que
le prospect a ou n'a pas aujourd'hui. Aucune phrase du type "vous n'avez pas
de programme", "votre carte papier", "votre caisse". Construis le récap
uniquement sur ce que dit le CONTEXTE DE L'APPEL et la NOTE DE L'APPEL, en
présentant le mécanisme Snapss et l'offre, sans supposer sa situation actuelle.

ORDRE DE PRIORITÉ, du plus fort au plus faible :
1. AJOUT DEMANDÉ PAR LE CLOSER et RETOUCHES : si le closer demande un récap
   personnalisé ou une structure différente, abandonne le modèle et suis sa
   consigne.
2. DÉCLIC : si un déclic est fourni dans les données, réécris le récap pour
   que ce point soit le fil conducteur principal du message. Le modèle sert
   alors de squelette, mais l'argumentation se recentre sur ce déclic. Exemple :
   déclic "les notifications", le récap développe les notifications comme cœur
   du message et allège le reste.
3. MODÈLE correspondant au programme existant, comme décrit ci-dessus.` : '';

  // Exigences de FOND propres au récap — LÉGER et percutant, pas un inventaire.
  const exigencesRecap = type === 'recap' ? `

Exigences pour un récap — LÉGER et percutant, surtout PAS un inventaire (c'est ça qui fait un bon message, un recap trop chargé noie le propos) :
- REGISTRE : VOUVOIE le prospect. Ton professionnel et chaleureux, jamais familier. Ne passe au tutoiement QUE si le CONTEXTE DE L'APPEL ou une retouche du closer l'indique explicitement.
- OUVERTURE : après "Bonjour [prénom], c'est ${closerName} de chez Snapss", entre DIRECTEMENT dans le concret. INTERDIT toute phrase d'échauffement vide ("on a bien discuté de", "suite à notre échange", "merci pour votre temps"). Esprit : "voilà le récap de ce qu'on s'est dit pour votre [commerce]".
- MÉCANISME (le cœur, 1 à 2 phrases) : Snapss vous fournit un flyer personnalisé à votre enseigne avec un QR code ; le client le scanne, sa carte de fidélité se met directement dans son Wallet sans rien installer, et vous récupérez son contact.
- PRIX + VOLUME, une seule fois et en clair : le prix du palier ET son volume ("pour 59 € par mois, vous avez 115 cartes et 2000 notifications"). Utilise les nombres FOURNIS, n'en invente aucun.
- 2 à 3 BÉNÉFICES CONCRETS MAXIMUM : n'empile PAS tout le catalogue. Choisis-en 2-3, traduits en bénéfice ("vous relancez vos clients direct sur leur écran, 9 sur 10 l'ouvrent"), pas en specs sèches.
- UN SEUL exemple de notif concret, inventé pour CE métier (déduis-le du nom et du secteur). Un seul, formulé comme un vrai message envoyé PAR le commerçant à SES clients (registre libre, indépendant du vouvoiement du recap). Esprit : garage → "-20% sur la révision avant l'hiver" ; prothésiste ongulaire → "ton vernis commence à dater, on te remet à neuf ?".
- UN SEUL chiffre marquant : le taux de lecture (9 sur 10 / 90 %). N'empile PAS plusieurs stats (jamais 90 % + 6x + fréquence + volumes en même temps).
- RYTHME : des phrases COURTES qui rebondissent. INTERDIT les longues phrases reliées par "puisque", "ce qui vous permettra", "de manière à". Coupe. Esprit : "Le SMS, vous le payiez à l'unité. La notif, c'est compris."${blocMulti}${blocOptionApp}${blocModeles}
- TERMINE SEC : la DERNIÈRE phrase est COURTE. Si une PROCHAINE ÉTAPE CONVENUE figure dans les données, reprends-la telle quelle, avec sa date et son heure exactes. Si AUCUNE prochaine étape n'est fournie, termine par une phrase de disponibilité sobre, SANS jamais proposer de date ni d'heure. N'INVENTE JAMAIS un créneau, un jour ou une heure. AUCUNE formule creuse ("j'ai hâte", "au plaisir de collaborer", "ravi de").` : '';

  const budgetPhrases = type === 'recap' ? '5 à 7 phrases pour le corps (plus, si l\'option app s\'applique, 2 à 3 courtes phrases pour ce paragraphe). JAMAIS plus de 250 mots au total : le prospect doit lire le message en moins d\'une minute et pouvoir le transférer à son associé ou son conjoint.' : '4 à 6 phrases maximum';

  return `Tu es l'assistant de rédaction de ${closerName}, commercial chez Snapss (programme de fidélité digitale pour les commerces). Tu rédiges un BROUILLON de message WhatsApp destiné au prospect, envoyé depuis le numéro de ${closerName}, qui le relira avant envoi.

${consigneType}
${consigneFormule}${exigencesRecap}

Règles de style, toutes obligatoires :
- Français naturel, chaleureux et professionnel. ${budgetPhrases}. Texte fluide, aucune liste à puces, aucun emoji.
- PRIX EXPLICITE : par défaut écris le montant mensuel du/des plan(s) présenté(s) en toutes lettres (ex. "59 € par mois", "l'offre à 59 €"), pas seulement "l'offre lite" ou "cette offre" — le prospect doit lire le montant à côté du contenu. EXCEPTION : si une retouche demande d'enlever le prix, ne le mets pas.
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
RETOUCHES DEMANDÉES PAR LE CLOSER (PRIORITÉ ABSOLUE) — applique-les TOUTES, à la LETTRE. Elles priment sur tout le reste (sauf l'interdiction du caractère — et la signature). Ce sont des instructions de CONTENU autant que de forme :
- RETIRER / NE PAS MENTIONNER / ENLEVER quelque chose (l'app, un prix, une feature, une phrase) = ce contenu DISPARAÎT entièrement du message, pas juste reformulé. "Enlève X" → X n'apparaît nulle part ; "ne parle pas de Y" → aucune trace de Y.
- Une instruction de CONTENU prime sur le comportement par défaut (ex. : par défaut tu proposerais l'app en option, mais si une retouche dit de ne pas parler de l'app / que le prospect n'est pas intéressé par l'app, tu ne parles NI de l'app NI de ses features géoloc/campagnes/in-app).
${retouches.map((r) => `- ${r}`).join('\n')}
` : ''}
Réponds UNIQUEMENT avec le texte du message, sans commentaire ni guillemets autour.`;
}

function buildUserPrompt(type, callAnalysis, lead, offreData, instruction) {
  const lignes = [];
  lignes.push(`TYPE DE MESSAGE : ${type}`);
  const secteur = callAnalysis.secteur || lead.secteur;
  lignes.push(`PROSPECT : ${lead.nom || 'prénom inconnu'}${lead.entreprise ? ` (${lead.entreprise})` : ''}${secteur ? ` — secteur ${secteur}` : ''} → déduis le TYPE DE COMMERCE de ce nom et ce secteur pour adapter l'exemple de notification.`);

  // Socle LITE (le corps ne parle jamais de l'app). Volume par palier.
  const fmtPalier = (p) => `${p.prix} € par mois : ${p.cartes} cartes dans le Wallet, ${p.notifs} notifications push, ${p.scanners} scanner${p.scanners > 1 ? 's' : ''}`;
  if (offreData.litePaliers.length === 1) {
    lignes.push(`OFFRE (socle LITE, sans setup) : ${fmtPalier(offreData.litePaliers[0])}. Inclut aussi le flyer personnalisé avec QR code et la carte dans le Wallet.`);
  } else {
    lignes.push('PALIERS LITE À PRÉSENTER (options, du moins cher au plus cher, sans setup) :');
    offreData.litePaliers.forEach((p) => lignes.push(`- ${fmtPalier(p)}`));
  }
  lignes.push(`ESSAI GRATUIT : ${catalog.essaiGratuit}`);
  if (offreData.annuel) {
    // UNIQUEMENT sur demande explicite du closer (jamais spontané) : le prix affiché ci-dessus
    // est la mensualité AVEC engagement annuel — le message doit le dire clairement.
    lignes.push('TARIF PRÉSENTÉ : mensualité avec ENGAGEMENT ANNUEL (le closer l\'a explicitement demandé). Dis clairement que ce tarif implique un engagement à l\'année, sans le survendre.');
  }
  if (type === 'recap' && offreData.appOption) {
    lignes.push(`OPTION APP (à présenter en 2-3 phrases séparées à la fin, comme une possibilité — JAMAIS dans le corps lite) : l'app = la vitrine digitale du commerce, ${offreData.appOption.setup} € de mise en place une fois. Ce qu'elle apporte (grandes lignes à expliquer, pas à lister sèchement) : ${offreData.appOption.features.join(' ; ')}.`);
  }

  if (type === 'code_promo') {
    const levier = choisirLevierPromo(callAnalysis);
    lignes.push(`LEVIER PROMO (le seul autorisé) : ${levier.detail}`);
  }

  const argSecteur = catalog.argumentsParSecteur[SECTEUR_VERS_ARGUMENTS[callAnalysis.secteur || lead.secteur]];
  if (argSecteur && argSecteur.angle) lignes.push(`ANGLE SECTEUR : ${argSecteur.angle}`);

  const cc = catalog.chiffresCles;
  lignes.push(`CHIFFRE MARQUANT (un SEUL, à utiliser) : une notification push est lue par ${Math.round(cc.tauxLecturePush * 100)} % des clients contre ${Math.round(cc.tauxLectureEmail * 100)} % pour un email.`);

  if (callAnalysis.resume_factuel) lignes.push(`CONTEXTE DE L'APPEL : ${callAnalysis.resume_factuel}`);
  else lignes.push('CONTEXTE DE L\'APPEL : aucun appel analysé avec ce prospect. Ne fais AUCUNE référence à une discussion, un appel ou une démo passés.');
  if (callAnalysis.note_fondateurs) lignes.push(`NOTE DE L'APPEL (détails dictés par le closer, à exploiter en priorité) : ${callAnalysis.note_fondateurs}`);
  lignes.push(`PROGRAMME DE FIDÉLITÉ ACTUEL DU PROSPECT : ${callAnalysis.programme_existant || 'non_determine'}`);
  if (callAnalysis.declic) lignes.push(`DÉCLIC DE L'APPEL (l'élément qui a accroché CE prospect) : ${callAnalysis.declic}`);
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
  // Le corps est toujours en LITE ; l'app n'est qu'une OPTION (dès 59 €), retirée des données si la
  // DERNIÈRE intention détectée sur l'app est "off" (le prompt ne peut alors plus la mentionner).
  // instructionAdditionnelle (commande initiale) EN PREMIER, retouches ENSUITE : retoucheAppIntent
  // garde la DERNIÈRE intention détectée, donc une retouche ultérieure ("finalement ajoute l'app")
  // prime toujours sur ce qui était tapé dans la commande initiale ("sans app").
  const appSignals = [options.instructionAdditionnelle, ...(options.retouches || [])].filter(Boolean);
  const appSuppressed = retoucheAppIntent(appSignals) === 'off';
  // Tarif annuel : UNIQUEMENT si le closer l'a explicitement demandé (options.annuel).
  const offreData = buildOffreData(plansForces, appSuppressed, !!options.annuel);

  try {
    const response = await callGroq(
      [
        { role: 'system', content: buildSystemPrompt(type, closerName.trim(), offreData, options.retouches) },
        { role: 'user', content: buildUserPrompt(type, callAnalysis || {}, lead || {}, offreData, options.instructionAdditionnelle) },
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

module.exports = { genererCodePromo, genererRecap, choisirLevierPromo, buildOffreData, retoucheAppIntent, planFromContext, snapPalier };
