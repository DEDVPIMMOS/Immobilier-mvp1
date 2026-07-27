// src/data/snapss-links.js — Liens Snapss à envoyer aux prospects (2026-07-27).
//
// SOURCE UNIQUE des liens d'essai / paiement / code promo, consommée par :
//  - snapss/liens.js (liste interactive WhatsApp « Lien » du sprint + commande texte « lien ») ;
//  - snapss/agent-prompt.js (l'agent répond en texte libre « c'est quoi le lien essai 7j »).
// JAMAIS de lien en dur dans tunnel.js ou ailleurs : tout passe par ce fichier.
//
// Contraintes Meta (interactive type "list") respectées ICI, à la source :
//  max 10 lignes AU TOTAL (on est exactement à 10) · titre de section ≤ 24 car ·
//  titre de ligne ≤ 24 car · description ≤ 72 car. Ne pas ajouter de ligne sans en retirer une.
//
// `value` = ce que le bot renvoie TEL QUEL au closer quand il sélectionne la ligne
// (URL brute ou code promo, RIEN autour — prêt à copier-coller vers le prospect).

'use strict';

const LIENS_SECTIONS = [
  {
    title: 'Accès Lite (préféré)',
    rows: [
      { id: 'lien_essai_7j', title: 'Essai 7j gratuit', description: '7 jours d\'essai gratuits (accès lite préférentiel)', value: 'https://snapss.io/fr/lite?offre' },
      { id: 'lien_direct', title: 'Accès direct', description: 'Accès lite direct, sans essai', value: 'https://snapss.io/fr/lite?direct' },
    ],
  },
  {
    title: 'Paiement Stripe',
    rows: [
      { id: 'lien_35', title: '35€/mois', description: 'Paiement direct Stripe', value: 'https://buy.stripe.com/9B6fZi2kY1mm9SQ1Kqds41g' },
      { id: 'lien_7j_offerts', title: '7j offerts', description: 'Paiement direct Stripe, 7 jours offerts', value: 'https://buy.stripe.com/aFa4gA3p28OO1mk1Kqds41e' },
      { id: 'lien_2sem_offertes', title: '2 sem offertes', description: 'Paiement direct Stripe, 2 semaines offertes', value: 'https://buy.stripe.com/dRm14o6Be4yy8OM60Gds41M' },
      { id: 'lien_59', title: '59€/mois', description: 'Paiement direct Stripe', value: 'https://buy.stripe.com/bJe14o2kY4yyaWUagWds402' },
      { id: 'lien_107', title: '107€/mois', description: 'Paiement direct Stripe', value: 'https://buy.stripe.com/aFa4gAcZC9SS8OM2Ouds404' },
      { id: 'lien_199', title: '199€/mois', description: 'Paiement direct Stripe', value: 'https://buy.stripe.com/4gM8wQcZC7KK5CA1Kqds40x' },
      { id: 'lien_599', title: '599€/mois', description: 'Paiement direct Stripe', value: 'https://buy.stripe.com/9B6dRaf7K9SSfda3Syds406' },
    ],
  },
  {
    title: 'Code promo',
    rows: [
      { id: 'lien_promo_snapss100', title: 'Code SNAPSS100', description: '1 mois offert — code à donner au prospect', value: 'SNAPSS100' },
    ],
  },
];

// Index plat id → ligne (résolution du list_reply).
const LIEN_BY_ID = {};
for (const s of LIENS_SECTIONS) for (const r of s.rows) LIEN_BY_ID[r.id] = r;

const CODE_PROMO_1_MOIS = 'SNAPSS100';

module.exports = { LIENS_SECTIONS, LIEN_BY_ID, CODE_PROMO_1_MOIS };
