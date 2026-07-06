// src/data/snapss-catalog.js
module.exports = {
  // LITE : carte Wallet + push, pas d'app dédiée
  lite: {
    start: { prix: 35, cartes: 65, notifs: 500, scanners: 1, campagnes: 0 },
    plus: { prix: 59, cartes: 115, notifs: 2000, scanners: 2, campagnes: 0 },
  },

  // APP : abonnement + setup 300€ one-shot, app dédiée à la marque
  app: {
    plus: { prix: 59, setup: 300, cartes: 115, notifs: 2000, scanners: 2, campagnes: 5 },
    enterprise: { prix: 107, setup: 300, cartes: 235, notifs: 5000, scanners: 4, campagnes: 10 },
    ultimate: { prix: 599, setup: 300, cartes: 1500, notifs: 50000, scanners: 20, campagnes: 50 },
  },

  levierPromo: {
    start: 50,   // cartes offertes 1er mois
    plus: 100,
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

  // exclusif à la version app, ne jamais pitcher sur un lite
  fonctionnalitesApp: [
    'menu et actualités du commerce',
    'programme de fidélité visible in-app',
    'notifications géolocalisées (auto quand le client passe dans un rayon défini)',
    'campagnes marketing (points contre avis Google 5 étoiles, follow Insta, etc.)',
    'jeux communautaires (roue gagnante)',
    'espace membre connecté',
  ],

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
      angle: 'notif géoloc quand le client passe à proximité',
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
    // pas d'un ordre fixe. On escalade seulement si le prospect résiste, jamais
    // l'inverse.
    leviersParResistance: {
      chaud: { levier: 'cartes_offertes', detail: '50 cartes sur le premier mois (100 si plan plus)' },
      tiede: { levier: 'semaine_offerte', detail: '1 semaine offerte en plus de l\'essai gratuit' },
      froid: { levier: 'mois_offert', detail: '1 mois offert' },
    },
  },
};
