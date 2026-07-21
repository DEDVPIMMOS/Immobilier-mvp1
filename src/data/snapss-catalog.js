// src/data/snapss-catalog.js
//
// MODÈLE PRODUIT (à respecter partout) — Snapss se vend en DEUX formules :
//  - LITE = le SOCLE : carte de fidélité dans le Wallet + notifications push + flyer personnalisé
//    avec QR code + scanner. Le VOLUME (nb de cartes, nb de notifs) dépend du palier. Vendable
//    seul, SANS setup. → `paliers` ci-dessous.
//  - APP = OPTION sur le socle lite (à partir de 59 €) : +300 € de setup one-shot. Débloque les
//    features EXCLUSIVES (notifs géolocalisées, campagnes marketing, fidélité/menu in-app, roue…).
//    → `appOption` ci-dessous.
//
// RÈGLE CRITIQUE : géoloc + campagnes marketing NÉCESSITENT l'app. Elles ne doivent JAMAIS
// apparaître dans un recap en version lite. Si on ne parle pas d'app, on ne parle ni de géoloc
// ni de campagnes.

// ============================================================================
// CRÉNEAUX D'APPEL — SOURCE UNIQUE (ne jamais dupliquer ailleurs)
// ----------------------------------------------------------------------------
// Fenêtres d'appel par `metier`, en minutes depuis minuit (heure de Paris),
// format NUMÉRIQUE exploitable pour le calcul (pas des strings d'affichage).
// Lue par le trieur (src/modules/snapss/trieur.js) ET par l'assistant
// (src/modules/snapss/briefing.js + assistant.js). Toute autre définition de
// créneaux d'appel a été supprimée : celle-ci fait foi.
//
// Deux formes de valeur :
//   • tableau de fenêtres [[début, fin], …] → créneaux STRICTS (hors fenêtre =
//     le lead est descendu jusqu'à l'ouverture de sa fenêtre, cf. trieur) ;
//   • JOURNEE (null) → pas de fenêtre stricte, appelable en journée
//     (jamais descendu par le trieur ; affiché dans la bande JOURNEE_AFFICHAGE
//     par le plan de l'assistant).
// Un metier absent de la table (dont metier null) → CRENEAU_DEFAUT (journée).
const H = (h, m = 0) => h * 60 + m;
const JOURNEE = null;

const CRENEAUX_APPEL = {
  restaurant: [[H(10), H(11, 15)], [H(14), H(18)]],       // 10h-11h15 · 14h-18h
  coiffeur:   [[H(13), H(14)], [H(18, 30), H(20)]],       // 13h-14h · 18h30-20h  (barber)
  institut:   [[H(10), H(11, 30)], [H(18), H(19, 30)]],   // 10h-11h30 · 18h-19h30
  retail:     [[H(10), H(11, 45)], [H(14, 30), H(16)]],   // 10h-11h45 · 14h30-16h
  // ⚠️ INERTE : aucun lead n'a metier="boulangerie" (ils sont classés "autre" ou
  // "restaurant" côté Snapss). Valeurs conservées pour activation auto si Snapss
  // expose un jour ce métier — ne s'applique à AUCUN lead aujourd'hui.
  boulangerie: [[H(10), H(11, 30)], [H(14, 30), H(16)]],  // 10h-11h30 · 14h30-16h
  tatoueur: JOURNEE,
  coach: JOURNEE,
  autre: JOURNEE,
};
const CRENEAU_DEFAUT = JOURNEE;              // metier inconnu / null → appelable en journée
const JOURNEE_AFFICHAGE = [[H(9), H(18)]];   // bande d'affichage "journée" pour le plan de l'assistant

// GARAGE : "garage" n'est PAS une valeur `metier` de l'API Snapss. Les garages/autos
// sont classés `metier="autre"` (ou null) et identifiables par le NOM d'entreprise.
// On leur applique un créneau 18h-20h par détection de nom, UNIQUEMENT quand le metier
// n'a pas déjà de fenêtre stricte (un vrai métier gagne toujours). Regex vérifiée sans
// faux positif sur les 554 leads réels (garage/auto/pneu/mécanique/carrosserie).
const GARAGE_RE = /\bgarages?\b|\bcarross\w*|\bpneus?\b|\bm[ée]cani\w*|\bauto(?:mobiles?)?\b/i;
const CRENEAU_GARAGE = [[H(18), H(20)]];     // 18h-20h

// BOULANGERIE : même principe que garage — pas une valeur `metier` API, les boulangeries sont
// classées `autre` (parfois `restaurant`/`retail`, où le metier strict gagne). Détection par NOM,
// validée le 2026-07-21 sur les 670 leads live + 1000 lignes prospects : 38 matchs live, TOUS de
// vraies boulangeries côté metier autre/null (le seul match hors-cible, un resto "…Pain-Salades",
// a un metier strict → jamais reclassé). 0 faux positif applicable.
// ⚠️ AUCUNE fenêtre appliquée (choix conscient : boulangerie reste "journée" — l'entrée
// CRENEAUX_APPEL.boulangerie ci-dessus reste INERTE). Détection = libellé/classification
// UNIQUEMENT (carte tunnel, filtre de sprint), jamais creneauxPourLead.
const BOULANGERIE_RE = /\bboulang\w*|\bfournils?\b|\bpains?\b/i;

/**
 * Métier RÉEL déduit du NOM pour les leads `metier` autre/null : 'garage' | 'boulangerie' | null.
 * Un metier strict (fenêtres définies) l'emporte toujours → null. Garage testé en premier
 * (il pilote une fenêtre via creneauxPourLead ; boulangerie est purement affichage/filtre).
 * @param {{metier?: string|null, nom_entreprise?: string}} lead
 */
function detecterMetierParNom(lead) {
  const metier = lead && lead.metier;
  if (Array.isArray(creneauxPourMetier(metier))) return null; // metier strict → on ne reclasse jamais
  const m = metier == null ? null : String(metier).toLowerCase();
  if (m !== null && m !== 'autre') return null; // tatoueur/coach : metier réel connu, pas de reclassement
  const nom = (lead && lead.nom_entreprise) || '';
  if (GARAGE_RE.test(nom)) return 'garage';
  if (BOULANGERIE_RE.test(nom)) return 'boulangerie';
  return null;
}

/**
 * Libellé métier pour l'AFFICHAGE (carte tunnel) : le metier API, enrichi de la détection par
 * nom — "autre (garage)", "autre (boulangerie)", "(boulangerie)" si metier null. Jamais utilisé
 * pour les fenêtres d'appel. Renvoie '' si rien à afficher.
 */
function metierAffiche(lead) {
  const det = detecterMetierParNom(lead);
  const metier = (lead && lead.metier) || '';
  if (!det) return metier;
  return metier ? `${metier} (${det})` : `(${det})`;
}

// Libellés d'affichage (prose LLM / docs) — dérivés de la source, jamais saisis à la main.
const METIER_LIBELLE = {
  restaurant: 'restaurants', coiffeur: 'coiffeurs', institut: 'instituts',
  retail: 'retail', boulangerie: 'boulangeries', tatoueur: 'tatoueurs', coach: 'coachs',
};

/** Fenêtres strictes d'un metier, ou null (JOURNEE) si pas de fenêtre stricte. */
function creneauxPourMetier(metier) {
  const v = CRENEAUX_APPEL[metier];
  return v === undefined ? CRENEAU_DEFAUT : v;
}

/**
 * Fenêtres d'appel d'un LEAD (metier + nom). Comme creneauxPourMetier, mais applique
 * en plus la détection garage par nom sur les leads "autre"/null (créneau 18h-20h).
 * Un metier à fenêtre stricte l'emporte toujours sur la détection de nom.
 * @param {{metier?: string|null, nom_entreprise?: string}} lead
 * @returns {Array<[number,number]>|null} fenêtres, ou JOURNEE (null)
 */
function creneauxPourLead(lead) {
  const metier = lead && lead.metier;
  const parMetier = creneauxPourMetier(metier);
  if (Array.isArray(parMetier)) return parMetier; // fenêtre stricte du metier → prioritaire
  const m = metier == null ? null : String(metier).toLowerCase();
  if ((m === null || m === 'autre') && GARAGE_RE.test((lead && lead.nom_entreprise) || '')) {
    return CRENEAU_GARAGE; // garage détecté par le nom → 18h-20h
  }
  return parMetier; // JOURNEE (coach, tatoueur, "autre" non-garage, null, inconnu)
}

function fmtCreneauMin(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, '0')}`;
}

/** Phrase des créneaux (source unique → prose pour le contexte LLM et les docs). */
function libelleCreneaux() {
  const stricts = [];
  const journee = [];
  for (const [metier, wins] of Object.entries(CRENEAUX_APPEL)) {
    if (Array.isArray(wins)) {
      const lib = METIER_LIBELLE[metier] || metier;
      stricts.push(`${lib} ${wins.map(([a, b]) => `${fmtCreneauMin(a)}-${fmtCreneauMin(b)}`).join(' et ')}`);
    } else if (metier !== 'autre') {
      // "autre" = catch-all, déjà couvert par "et autres commerces" ci-dessous.
      journee.push(METIER_LIBELLE[metier] || metier);
    }
  }
  const parts = [...stricts];
  if (journee.length) parts.push(`${journee.join(', ')} et autres commerces appelables en journée`);
  return parts.join(' ; ');
}

module.exports = {
  // Créneaux d'appel — source unique (voir bloc ci-dessus).
  creneauxAppel: CRENEAUX_APPEL,
  creneauDefaut: CRENEAU_DEFAUT,
  journeeAffichage: JOURNEE_AFFICHAGE,
  creneauxPourMetier,
  creneauxPourLead,
  libelleCreneaux,
  fmtCreneauMin,
  // Détection garage par nom (leads metier autre/null) — réutilisée par les sprints filtrés.
  garageRe: GARAGE_RE,
  // Détection boulangerie par nom (affichage + filtre UNIQUEMENT, jamais de fenêtre).
  boulangerieRe: BOULANGERIE_RE,
  detecterMetierParNom,
  metierAffiche,

  // Le SOCLE de chaque palier est LITE (carte Wallet + push + flyer/QR + scanner + volume).
  // Le volume dépend du palier. Toujours vendable seul, SANS setup.
  // DEUX PRIX PAR PALIER (corrigé Arthur 2026-07-21, ils COEXISTENT — 29 ne remplace PAS 35) :
  //  - `prix` = mensuel SANS engagement → le DÉFAUT, le seul qu'ImmOS présente spontanément ;
  //  - `prixAnnuel` = mensualité AVEC engagement annuel → mentionné UNIQUEMENT si le closer le
  //    demande explicitement ("intéressé par l'annuel", retouche), jamais spontanément (même
  //    règle de comportement que l'option app).
  paliers: {
    35:  { prix: 35,  prixAnnuel: 29,  cartes: 65,   notifs: 500,   scanners: 1 },
    59:  { prix: 59,  prixAnnuel: 49,  cartes: 115,  notifs: 2000,  scanners: 2 },
    107: { prix: 107, prixAnnuel: 89,  cartes: 235,  notifs: 5000,  scanners: 4 },
    599: { prix: 599, prixAnnuel: 499, cartes: 1500, notifs: 50000, scanners: 20 },
  },

  // L'APP est une OPTION sur le socle lite. Disponible à partir de 59 €, +300 € de setup one-shot.
  // Les features ci-dessous NÉCESSITENT l'app → jamais dans un recap lite.
  appOption: {
    setup: 300,
    disponibleAPartirDe: 59,
    // Grandes lignes à donner quand on présente l'app en option : l'idée = TA VITRINE DIGITALE
    // (l'app à ton image + fidélité + campagnes + géoloc), pas une liste sèche de 2 features.
    // Seule liste de features consommée par le recap (source unique — pas de doublon à maintenir).
    featuresOption: [
      'une application à ton image, avec ton menu et tes actualités',
      'un programme de fidélité visible directement dans l\'app',
      'les campagnes marketing (avis Google, follow Insta)',
      'les notifications géolocalisées',
    ],
  },

  essaiGratuit: '7 jours',

  chiffresCles: {
    tauxLecturePush: 0.90,
    tauxLectureEmail: 0.02,
    notifVsSms: '6x moins cher',
    frequenceAchat: '+30%',
    panierMoyen: '+18%',
    fideliserVsAcquerir: '6x moins cher',
    ltvClientFidele: '10x plus de CA qu\'un nouveau client',
  },

  integrationsCaisse: ['L\'Addition', 'Lightspeed', 'Hiboutik', 'Odoo', 'SumUp', 'Shopify POS'],
  integrationsEcommerce: ['Shopify', 'WooCommerce', 'PrestaShop', 'Stripe'],

  cartesSupplementaires: '0,55€ à 0,75€ / carte',
  notificationsSupplementaires: '50€ à 390€',

  // Angles de closing par secteur. SEUL champ lu : `.angle` (redaction.js).
  // Les créneaux d'appel NE vivent plus ici → voir `creneauxAppel` (source unique).
  argumentsParSecteur: {
    restaurant: {
      angle: 'la carte digitale ne se perd jamais, contrairement à la carte papier',
    },
    retail: {
      angle: 'relancer le client par push quand il n\'est pas revenu depuis un moment',
    },
    wellness_barber: {
      angle: 'positionner comme "carte de membre" plutôt que "carte de fidélité" sur le premium',
    },
  },

  reglesClosing: {
    planParDefaut: 35,
    monterSeulementSi: 'le prospect amène lui-même le sujet (app, Shopify, volume, campagnes)',
    jamaisPourCeMois: true, // toujours "pour aujourd'hui"
    maxRelancesFroid: 3,

    // échelle de résistance : le levier dépend du score_intention du CR post-appel,
    // pas d'un ordre fixe. On escalade seulement si le prospect résiste, jamais l'inverse.
    leviersParResistance: {
      chaud: { levier: 'cartes_offertes', detail: '50 cartes sur le premier mois (100 si palier 59 € et plus)' },
      tiede: { levier: 'semaine_offerte', detail: '1 semaine offerte en plus de l\'essai gratuit' },
      froid: { levier: 'mois_offert', detail: '1 mois offert' },
    },
  },
};
