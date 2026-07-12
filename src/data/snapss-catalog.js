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
module.exports = {
  // Le SOCLE de chaque palier est LITE (carte Wallet + push + flyer/QR + scanner + volume).
  // Le volume dépend du palier. Toujours vendable seul, SANS setup.
  paliers: {
    35:  { prix: 35,  cartes: 65,   notifs: 500,   scanners: 1 },
    59:  { prix: 59,  cartes: 115,  notifs: 2000,  scanners: 2 },
    107: { prix: 107, cartes: 235,  notifs: 5000,  scanners: 4 },
    599: { prix: 599, cartes: 1500, notifs: 50000, scanners: 20 },
  },

  // L'APP est une OPTION sur le socle lite. Disponible à partir de 59 €, +300 € de setup one-shot.
  // Les features ci-dessous NÉCESSITENT l'app → jamais dans un recap lite.
  appOption: {
    setup: 300,
    disponibleAPartirDe: 59,
    // 1-2 features clés à citer quand on présente l'app en option (les plus vendeuses).
    featuresCles: ['les notifications géolocalisées', 'les campagnes marketing'],
    // Panorama complet (débloqué par l'app) — pour référence, pas à empiler dans un recap.
    featuresCompletes: [
      'une application personnalisée à ton enseigne',
      'les notifications géolocalisées (offre auto quand le client passe à proximité)',
      'les campagnes marketing (avis Google 5 étoiles, follow Insta, etc.)',
      'le programme de fidélité visible dans l\'app',
      'le menu et les actualités du commerce dans l\'app',
      'la roue de la fortune et les jeux communautaires',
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

  argumentsParSecteur: {
    restaurant: {
      creneaux: ['9h30-11h30', '15h30-17h30'],
      eviter: ['12h-14h (service)', '18h+ (rush soir)'],
      angle: 'la carte digitale ne se perd jamais, contrairement à la carte papier',
    },
    retail: {
      creneaux: ['10h-12h', '14h-17h'],
      eviter: ['lundi matin'],
      angle: 'relancer le client par push quand il n\'est pas revenu depuis un moment',
    },
    wellness_barber: {
      creneaux: ['13h-15h', 'mardi/mercredi'],
      eviter: ['vendredi/samedi (rush)'],
      angle: 'positionner comme "carte de membre" plutôt que "carte de fidélité" sur le premium',
    },
    food_truck: {
      creneaux: ['9h-11h', '15h-17h'],
      eviter: ['11h30-14h (service)'],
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
