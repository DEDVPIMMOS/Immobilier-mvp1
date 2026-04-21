/**
 * notif-handlers.js — Handlers boutons notifications contextuelles
 * Patterns : notif_relance_[id], notif_ignore_[id], notif_reporter_[id], notif_appel_[id], notif_rapport_[id]
 */

const { sendTextMessage } = require('./client');
const { supabase } = require('../../shared/supabase');

async function handleNotifButton(from, buttonId) {
  if (!supabase) return;

  if (buttonId.startsWith('notif_relance_')) {
    const dossierId = buttonId.replace('notif_relance_', '');
    const { data: dossier } = await supabase.from('dossiers_ab')
      .select('acquereur_id, bien_id').eq('id', dossierId).maybeSingle();
    if (!dossier) { await sendTextMessage(from, 'Dossier introuvable.').catch(() => {}); return; }

    // Créer action relance J+1
    const { error: errIns1 } = await supabase.from('actions_suivi').insert({
      acquereur_id: dossier.acquereur_id, bien_id: dossier.bien_id,
      type_action: 'relance', statut: 'en_attente',
      date_prevue: new Date(Date.now() + 86400000).toISOString(),
      argumentaire: 'Relance suite alerte score en baisse / inactivité',
    });
    if (errIns1) console.error('[NOTIF] ✗ insert action relance:', errIns1.message);
    await sendTextMessage(from, '✅ Relance programmée pour demain.').catch(() => {});
    return;
  }

  if (buttonId.startsWith('notif_reporter_')) {
    const dossierId = buttonId.replace('notif_reporter_', '');
    const newDeadline = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
    const { error } = await supabase.from('dossiers_ab')
      .update({ nego_deadline: newDeadline }).eq('id', dossierId);
    if (error && error.message && error.message.includes('column')) {
      await sendTextMessage(from, 'Colonnes négociation pas encore en base. Exécutez la migration 010.').catch(() => {});
    } else {
      await sendTextMessage(from, `⏳ Deadline reportée de 48h (${new Date(newDeadline).toLocaleDateString('fr-FR')}).`).catch(() => {});
    }
    return;
  }

  if (buttonId.startsWith('notif_appel_')) {
    const dossierId = buttonId.replace('notif_appel_', '');
    const { data: dossier } = await supabase.from('dossiers_ab')
      .select('bien_id').eq('id', dossierId).maybeSingle();
    if (dossier?.bien_id) {
      const { data: job } = await supabase.from('jobs').select('input_meta_json')
        .eq('bien_id', dossier.bien_id).order('created_at', { ascending: true }).limit(1).maybeSingle();
      const tel = job?.input_meta_json?.tel_proprietaire || job?.input_meta_json?.telephone_proprietaire;
      if (tel) {
        await sendTextMessage(from, `📞 Numéro vendeur : ${tel}`).catch(() => {});
      } else {
        await sendTextMessage(from, 'Numéro vendeur non renseigné.').catch(() => {});
      }
    }
    return;
  }

  if (buttonId.startsWith('notif_rapport_')) {
    const bienId = buttonId.replace('notif_rapport_', '');
    await sendTextMessage(from, `📋 Lancez le CR vendeur hebdo pour ce bien depuis le dashboard, ou attendez dimanche 18h.`).catch(() => {});
    return;
  }

  if (buttonId.startsWith('notif_ignore_')) {
    await sendTextMessage(from, 'OK, alerte ignorée.').catch(() => {});
    return;
  }
}

module.exports = { handleNotifButton };
