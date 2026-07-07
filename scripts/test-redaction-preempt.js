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
    console.log(`    État après commande : ${s.state} ${s.state === 'attente_redaction' ? '✓' : '✗'}`);
    console.log(`    pending_call nettoyé : ${s.pending_call ? 'NON ✗' : 'oui ✓'}`);
    if (s.state !== 'attente_redaction') throw new Error(`état attendu attente_redaction, obtenu ${s.state}`);
    if (s.pending_call) throw new Error('pending_call post-appel non nettoyé (risque de re-boucle)');

    // Étape 2 : "Non" → doit sortir proprement, revenir à idle, PAS "donne le nom exact".
    sent.length = 0;
    const handled = await handleRedactionReply(PHONE, 'Non');
    console.log(`\n[2] "Non" → géré par le flux rédaction : ${handled ? 'oui ✓' : 'NON ✗'}`);
    console.log(`    Réponse : "${last()}"`);
    if (/donne le nom exact/i.test(last())) throw new Error('BOUCLE : "donne le nom exact" (flux post-appel)');

    s = await getSession(PHONE);
    console.log(`    État après "Non" : ${s.state} ${s.state === 'idle' ? '✓ (sortie propre)' : '✗'}`);
    if (s.state !== 'idle') throw new Error(`après "Non", état attendu idle, obtenu ${s.state}`);

    // Étape 3 : un message quelconque ensuite ne doit PLUS être happé par le flux rédaction.
    sent.length = 0;
    const stillHandled = await handleRedactionReply(PHONE, 'Non');
    console.log(`\n[3] "Non" à nouveau (état idle) → flux rédaction l'ignore : ${stillHandled ? 'NON ✗ (encore actif)' : 'oui ✓'}`);
    if (stillHandled) throw new Error('le flux rédaction happe encore les messages après sortie');

    console.log('\n✅ OK : la commande recap préempte la confirmation post-appel, "Non" sort proprement, aucune boucle.');
  } finally {
    await clearSession(PHONE);
  }
  process.exit(0);
})().catch((err) => { console.error(`\nÉCHEC : ${err.message}`); process.exit(1); });
