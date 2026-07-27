/**
 * scripts/test-redaction-preempt.js — Reproduit le bug de boucle signalé en prod :
 * session en attente_confirmation_lead (CR post-appel) → l'utilisateur tape une commande
 * recap → doit PRÉEMPTER la confirmation (pas être avalée) → "Non" doit SORTIR proprement,
 * jamais reboucler. Stub du client WhatsApp (aucun envoi réel). Session store Supabase réel.
 */

require('dotenv').config();

// Stub whatsapp/client AVANT de charger redaction-command : capture les envois, n'appelle pas Meta.
const clientPath = require.resolve('../src/modules/whatsapp/client');
const sent = [];
require.cache[clientPath] = {
  id: clientPath,
  filename: clientPath,
  loaded: true,
  exports: {
    sendTextMessage: async (to, msg) => { sent.push(msg); },
    sendQuickReplyButtons: async () => {},
    downloadMedia: async () => Buffer.from(''),
  },
};

const { handleRedactionCommand, handleRedactionReply } = require('../src/modules/snapss/redaction-command');
const { getSession, saveSession, clearSession } = require('../src/modules/whatsapp/session-store');

const PHONE = 'test_preempt_' + '0000';

// Multi-closer (13/07, Décision 3 strict) : un numéro inconnu est refusé AVANT toute
// préemption → on seed le numéro de test avec la clé env (hook de test officiel).
const closersMod = require('../src/modules/snapss/closers');
closersMod._setClosersForTest(new Map([[PHONE, { snapss_api_key: process.env.SNAPSS_CRM_API_KEY, nom: 'Testeur', actif: true }]]));
const last = () => sent[sent.length - 1] || '';

(async () => {
  try {
    // Étape 0 : on simule une confirmation de CR post-appel EN COURS (comme après un vocal).
    await saveSession(PHONE, {
      state: 'attente_confirmation_lead',
      pending_call: { call_id: 'fake-call', candidates: [{ id: 'x', nom_entreprise: 'Le Fauteuil', nom_contact: 'Léo MOUGENE' }], summary: 'RDV_PRIS', created_at: Date.now() },
    });
    console.log('État initial : attente_confirmation_lead (CR post-appel en attente)');

    // Étape 1 : l'utilisateur tape une commande recap. Elle DOIT préempter (routing appelle
    // handleRedactionCommand en premier). Ici on l'appelle directement comme le fait le routing.
    sent.length = 0;
    const took = await handleRedactionCommand(PHONE, 'recap pour Léo Mougene de Le Fauteuil');
    console.log(`\n[1] Commande recap → handleRedactionCommand a pris la main : ${took ? 'oui ✓' : 'NON ✗'}`);
    console.log(`    Réponse : "${last()}"`);
    if (!took) throw new Error('la commande recap n\'a pas préempté');
    if (/validation en cours|action en cours/i.test(last())) throw new Error('préemption refusée ("action en cours")');
    if (/Je valide \?/i.test(last())) throw new Error('message du flux post-appel : la commande a été avalée');

    let s = await getSession(PHONE);
    // Depuis le matching flexible (2026-07-27), « Le Fauteuil » peut résoudre EXACT → le
    // brouillon part directement (état attente_retouche_redaction). Les DEUX états prouvent
    // la préemption ; seule la sortie propre diffère (« Non » vs « c'est bon »).
    const ETATS_OK = ['attente_redaction', 'attente_retouche_redaction'];
    console.log(`    État après commande : ${s.state} ${ETATS_OK.includes(s.state) ? '✓' : '✗'}`);
    console.log(`    pending_call nettoyé : ${s.pending_call ? 'NON ✗' : 'oui ✓'}`);
    if (!ETATS_OK.includes(s.state)) throw new Error(`état attendu attente_redaction|attente_retouche_redaction, obtenu ${s.state}`);
    if (s.pending_call) throw new Error('pending_call post-appel non nettoyé (risque de re-boucle)');

    if (s.state === 'attente_redaction') {
      // Étape 2a : "Non" → doit sortir proprement, revenir à idle, PAS "donne le nom exact".
      sent.length = 0;
      const handled = await handleRedactionReply(PHONE, 'Non');
      console.log(`\n[2] "Non" → géré par le flux rédaction : ${handled ? 'oui ✓' : 'NON ✗'}`);
      console.log(`    Réponse : "${last()}"`);
      if (/donne le nom exact/i.test(last())) throw new Error('BOUCLE : "donne le nom exact" (flux post-appel)');
    } else {
      // Étape 2b : résolution exacte → brouillon déjà envoyé, on sort de la boucle de retouche.
      const { handleRedactionRetouche } = require('../src/modules/snapss/redaction-command');
      sent.length = 0;
      const handled = await handleRedactionRetouche(PHONE, "c'est bon");
      console.log(`\n[2] "c'est bon" → sortie de la boucle de retouche : ${handled ? 'oui ✓' : 'NON ✗'}`);
      console.log(`    Réponse : "${last()}"`);
      if (!handled) throw new Error('la sortie de boucle de retouche n\'a pas été gérée');
    }

    s = await getSession(PHONE);
    console.log(`    État après sortie : ${s.state} ${s.state === 'idle' ? '✓ (sortie propre)' : '✗'}`);
    if (s.state !== 'idle') throw new Error(`après sortie, état attendu idle, obtenu ${s.state}`);

    // Étape 3 : un message quelconque ensuite ne doit PLUS être happé par le flux rédaction.
    sent.length = 0;
    const stillHandled = await handleRedactionReply(PHONE, 'Non');
    console.log(`\n[3] "Non" à nouveau (état idle) → flux rédaction l'ignore : ${stillHandled ? 'NON ✗ (encore actif)' : 'oui ✓'}`);
    if (stillHandled) throw new Error('le flux rédaction happe encore les messages après sortie');

    console.log('\n✅ OK : la commande recap préempte la confirmation post-appel, la sortie est propre, aucune boucle.');
  } finally {
    await clearSession(PHONE);
  }
  process.exit(0);
})().catch((err) => { console.error(`\nÉCHEC : ${err.message}`); process.exit(1); });
