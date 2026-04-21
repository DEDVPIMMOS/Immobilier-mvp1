/**
 * cr-vendeur-handlers.js — Handlers boutons CR vendeur hebdo
 * Extrait de flows.js pour rester sous 400 lignes
 */

const { sendTextMessage, sendQuickReplyButtons } = require('./client');
const { groqFetch, sanitizeForPrompt } = require('../../shared/helpers');
const errorLogger = require('../../shared/error-logger');

/**
 * Gère les boutons du CR vendeur hebdo
 */
async function handleCrVendeurButton(from, buttonId, session) {
  const { _rapports } = require('../cron/cr-vendeur-hebdo');
  const { supabase: sb } = require('../../shared/supabase');

  if (buttonId.startsWith('crvendeur_send_')) {
    const bienId = buttonId.replace('crvendeur_send_', '');
    const cached = _rapports.get(bienId);
    if (!cached) {
      await sendTextMessage(from, 'Rapport expiré. Relancez le cron.').catch(() => {});
      return;
    }
    const { data: job } = await sb.from('jobs').select('input_meta_json')
      .eq('bien_id', bienId).order('created_at', { ascending: true }).limit(1).maybeSingle();
    const telProprio = job?.input_meta_json?.tel_proprietaire || job?.input_meta_json?.telephone_proprietaire || null;

    if (telProprio) {
      const cleanPhone = telProprio.replace(/[^0-9]/g, '');
      const encodedMsg = encodeURIComponent(cached.rapport.slice(0, 1000));
      await sendTextMessage(from, `Lien WhatsApp pour le proprio :\nhttps://wa.me/${cleanPhone}?text=${encodedMsg}`).catch(() => {});
    } else {
      await sendTextMessage(from, `Numéro proprio non renseigné pour ${cached.adresse}.\nVoici le rapport à copier-coller :\n\n${cached.rapport}`).catch(() => {});
    }

    if (sb) {
      await sb.from('timeline_events').insert({
        bien_id: bienId, type: 'cr_vendeur_hebdo_envoye', type_event: 'cr_vendeur_hebdo_envoye',
        note: 'CR vendeur hebdo envoyé au propriétaire', date_event: new Date().toISOString(), source: 'auto'
      }).then(({ error }) => { if (error) console.error('[CR-VENDEUR] ✗ Timeline fail:', error.message); }).catch(() => {});
    }
    console.log(`[WhatsApp] ✓ CR vendeur hebdo envoyé pour bien ${bienId}`);
    return;
  }

  if (buttonId.startsWith('crvendeur_edit_')) {
    const bienId = buttonId.replace('crvendeur_edit_', '');
    session._crVendeurEditBienId = bienId;
    session.state = 'attente_edit_cr_vendeur';
    await sendTextMessage(from, 'Envoie-moi tes modifications en texte. Je reformule le rapport.').catch(() => {});
    return;
  }

  if (buttonId.startsWith('crvendeur_skip_')) {
    const bienId = buttonId.replace('crvendeur_skip_', '');
    const cached = _rapports.get(bienId);
    const adresse = cached?.adresse || 'ce bien';
    await sendTextMessage(from, `OK, pas de rapport pour ${adresse} cette semaine.`).catch(() => {});
    if (sb) {
      await sb.from('timeline_events').insert({
        bien_id: bienId, type: 'cr_vendeur_hebdo_skip', type_event: 'cr_vendeur_hebdo_skip',
        note: 'CR vendeur hebdo skippé par l\'agent', date_event: new Date().toISOString(), source: 'auto'
      }).then(({ error }) => { if (error) console.error('[CR-VENDEUR] ✗ Timeline skip fail:', error.message); }).catch(() => {});
    }
    return;
  }
}

/**
 * Gère l'état attente_edit_cr_vendeur (modification du rapport)
 */
async function handleEditCrVendeur(from, text, session) {
  const bienId = session._crVendeurEditBienId;
  const { _rapports } = require('../cron/cr-vendeur-hebdo');
  const cached = _rapports.get(bienId);
  if (!cached) {
    await sendTextMessage(from, 'Rapport expiré. Relancez le cron.').catch(() => {});
    session.state = 'idle';
    return;
  }
  try {
    await sendTextMessage(from, 'Modification en cours...').catch(() => {});
    const res = await groqFetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        messages: [
          { role: 'system', content: 'Tu es un rédacteur immobilier haut de gamme. Reformule ce rapport en intégrant les modifications demandées. Garde le même ton professionnel. 100-200 mots. Ne nomme jamais les acquéreurs.' },
          { role: 'user', content: `Rapport original :\n${cached.rapport}\n\nModifications demandées :\n${sanitizeForPrompt(text, 500)}` },
        ],
        temperature: 0.3, max_tokens: 600,
      }),
    }, 20000);
    const data = await res.json();
    const newRapport = (data.choices?.[0]?.message?.content || '').trim();
    if (newRapport) {
      _rapports.set(bienId, { ...cached, rapport: newRapport, ts: Date.now() });
      await sendTextMessage(from, `Rapport modifié pour *${cached.adresse}* :\n\n${newRapport}`);
      await sendQuickReplyButtons(from, 'Que faire ?', [
        { id: `crvendeur_send_${bienId}`, title: 'Envoyer au proprio' },
        { id: `crvendeur_edit_${bienId}`, title: 'Modifier encore' },
        { id: `crvendeur_skip_${bienId}`, title: 'Pas cette semaine' },
      ]);
    } else {
      await sendTextMessage(from, 'Erreur reformulation. Réessaie.').catch(() => {});
    }
  } catch (err) {
    errorLogger.log('[WhatsApp]', err instanceof Error ? err : new Error(String(err)));
    console.error('[WhatsApp] ✗ Edit CR vendeur:', err.message);
    await sendTextMessage(from, 'Erreur lors de la modification.').catch(() => {});
  }
  session.state = 'idle';
  session._crVendeurEditBienId = null;
}

module.exports = { handleCrVendeurButton, handleEditCrVendeur };
