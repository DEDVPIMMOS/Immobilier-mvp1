/**
 * services/suivi-proactif.js
 * CRON quotidien — relance l'agent si silence après relance envoyée
 * Déclenchable via GET /api/cron/suivi-proactif
 */

const { supabase } = require('../../shared/supabase');
const { sendTextMessage, sendQuickReplyButtons } = require('../whatsapp/client');

// Anti-spam : Set de dossier_ab_id déjà relancés (TTL 3 jours en mémoire)
const _suiviEnvoyes = new Map(); // dossier_ab_id → timestamp
const SUIVI_TTL_MS = 3 * 24 * 60 * 60 * 1000; // 3 jours
const MAX_SUIVIS_PAR_JOUR = 10;

function cleanExpired() {
  const now = Date.now();
  for (const [id, ts] of _suiviEnvoyes) {
    if (now - ts > SUIVI_TTL_MS) _suiviEnvoyes.delete(id);
  }
}

/**
 * Trouve les actions "relance" faites il y a 2-3 jours sans suivi récent
 * et envoie un WhatsApp à l'agent pour chaque
 */
async function runSuiviProactif() {
  if (!supabase) { console.warn('[SUIVI] Supabase non configuré'); return { sent: 0 }; }

  const agentPhone = process.env.WHATSAPP_AGENT_PHONE;
  if (!agentPhone) { console.warn('[SUIVI] WHATSAPP_AGENT_PHONE non configuré'); return { sent: 0 }; }

  cleanExpired();

  // Actions relance faites il y a 2-3 jours
  const now = new Date();
  const j3 = new Date(now); j3.setDate(j3.getDate() - 3);
  const j2 = new Date(now); j2.setDate(j2.getDate() - 2);

  const { data: actions, error } = await supabase
    .from('actions_suivi')
    .select('id, acquereur_id, bien_id, date_prevue, type_action')
    .in('type_action', ['relance', 'appel_direct', 'relance_prix'])
    .eq('statut', 'fait')
    .gte('date_prevue', j3.toISOString())
    .lte('date_prevue', j2.toISOString())
    .limit(20);

  if (error) { console.error('[SUIVI] Erreur query actions:', error.message); return { sent: 0, error: error.message }; }
  if (!actions || !actions.length) { console.log('[SUIVI] Aucune action à suivre'); return { sent: 0 }; }

  let sent = 0;
  const skipped = [];

  for (const action of actions) {
    if (sent >= MAX_SUIVIS_PAR_JOUR) { console.log('[SUIVI] Max suivis atteint'); break; }

    // Trouver le dossier AB
    const { data: dossier } = await supabase
      .from('dossiers_ab')
      .select('id')
      .eq('acquereur_id', action.acquereur_id)
      .eq('bien_id', action.bien_id)
      .maybeSingle();

    if (!dossier?.id) { skipped.push(action.id); continue; }

    // Anti-doublon
    if (_suiviEnvoyes.has(dossier.id)) { skipped.push(action.id); continue; }

    // Charger nom acquéreur et adresse bien
    const [acqRes, bienRes] = await Promise.all([
      supabase.from('acquereurs').select('nom').eq('id', action.acquereur_id).single(),
      supabase.from('biens').select('adresse').eq('id', action.bien_id).single(),
    ]);
    const nom = acqRes.data?.nom || 'l\'acquéreur';
    const adresse = bienRes.data?.adresse || 'le bien';

    // Envoyer le message WhatsApp
    try {
      const did = dossier.id;
      await sendQuickReplyButtons(
        agentPhone,
        `Des nouvelles de ${nom} pour ${adresse} ?`,
        [
          { id: `suivi_repondu_${did}`, title: '✅ A répondu' },
          { id: `suivi_silence_${did}`, title: '😶 Silence radio' },
          { id: `suivi_appel_${did}`, title: '📞 Je l\'appelle' },
        ]
      );
      _suiviEnvoyes.set(dossier.id, Date.now());
      sent++;
      console.log(`[SUIVI] ✓ Envoyé pour ${nom} × ${adresse}`);
    } catch (err) {
      console.error(`[SUIVI] ✗ Envoi échoué pour ${nom}:`, err.message);
    }
  }

  console.log(`[SUIVI] Terminé — ${sent} envoyé(s), ${skipped.length} skippé(s)`);
  return { sent, skipped: skipped.length, total: actions.length };
}

/**
 * Gère les clics sur boutons suivi (suivi_repondu_, suivi_silence_, suivi_appel_)
 * @param {string} from - Numéro agent
 * @param {string} buttonId - ID du bouton
 */
async function handleSuiviButton(from, buttonId) {
  const parts = buttonId.split('_');
  const type = parts[1]; // repondu, silence, appel
  const dossierIdPrefix = parts.slice(2).join('_');

  const { data: dossier } = await supabase
    .from('dossiers_ab')
    .select('id, acquereur_id, bien_id, intention_score')
    .eq('id', dossierIdPrefix)
    .maybeSingle();
  if (!dossier) {
    await sendTextMessage(from, 'Dossier introuvable.').catch(() => {});
    return;
  }

  if (type === 'repondu') {
    // Créer timeline event + demander le contenu
    const { error: errIns1 } = await supabase.from('timeline_events').insert({
      dossier_ab_id: dossier.id, acquereur_id: dossier.acquereur_id, bien_id: dossier.bien_id,
      type: 'retour_client', type_event: 'retour_client',
      date: new Date().toISOString(), date_event: new Date().toISOString(),
      note: 'Client a répondu (détails à venir)', source: 'agent'
    });
    if (errIns1) console.error('[SUIVI] ✗ insert timeline retour_client:', errIns1.message);
    await sendTextMessage(from, 'Noté ! Que dit-il ? (Envoie un vocal ou un texte)').catch(() => {});
    // Le prochain message de l'agent sera traité par le handler normal (texte/vocal → update-situation)
  }

  if (type === 'silence') {
    // Dégrader score de 1 (min 1)
    const newScore = Math.max(1, (dossier.intention_score || 5) - 1);
    const statut = newScore >= 7 ? 'chaud' : newScore >= 4 ? 'tiede' : 'froid';
    const { error: errUpd1 } = await supabase.from('dossiers_ab').update({ intention_score: newScore, statut }).eq('id', dossier.id);
    if (errUpd1) console.error('[SUIVI] ✗ update dossiers_ab score:', errUpd1.message);
    const { error: errUpd2 } = await supabase.from('acquereurs').update({ intention_score: newScore, statut_suivi: statut }).eq('id', dossier.acquereur_id);
    if (errUpd2) console.error('[SUIVI] ✗ update acquereurs score:', errUpd2.message);

    // Créer timeline event
    const { error: errIns2 } = await supabase.from('timeline_events').insert({
      dossier_ab_id: dossier.id, acquereur_id: dossier.acquereur_id, bien_id: dossier.bien_id,
      type: 'silence', type_event: 'silence',
      date: new Date().toISOString(), date_event: new Date().toISOString(),
      note: `Silence radio — score dégradé à ${newScore}/10`, source: 'auto'
    });
    if (errIns2) console.error('[SUIVI] ✗ insert timeline silence:', errIns2.message);

    // Créer relance J+5
    const dateRelance = new Date();
    dateRelance.setDate(dateRelance.getDate() + 5);
    const { error: errIns3 } = await supabase.from('actions_suivi').insert({
      acquereur_id: dossier.acquereur_id, bien_id: dossier.bien_id,
      type: 'relance', type_action: 'relance',
      date_prevue: dateRelance.toISOString(), statut: 'a_faire',
      argumentaire: 'Relance après silence radio'
    });
    if (errIns3) console.error('[SUIVI] ✗ insert action relance J+5:', errIns3.message);

    await sendTextMessage(from, `Noté. Score ${newScore}/10. Relance programmée dans 5 jours.`).catch(() => {});
  }

  if (type === 'appel') {
    // Créer action appel pour aujourd'hui
    const { error: errIns4 } = await supabase.from('actions_suivi').insert({
      acquereur_id: dossier.acquereur_id, bien_id: dossier.bien_id,
      type: 'appel_direct', type_action: 'appel_direct',
      date_prevue: new Date().toISOString(), statut: 'a_faire',
      argumentaire: 'Appel suite à silence radio'
    });
    if (errIns4) console.error('[SUIVI] ✗ insert action appel:', errIns4.message);

    const { error: errIns5 } = await supabase.from('timeline_events').insert({
      dossier_ab_id: dossier.id, acquereur_id: dossier.acquereur_id, bien_id: dossier.bien_id,
      type: 'appel', type_event: 'appel',
      date: new Date().toISOString(), date_event: new Date().toISOString(),
      note: 'Appel prévu par l\'agent', source: 'agent'
    });
    if (errIns5) console.error('[SUIVI] ✗ insert timeline appel:', errIns5.message);

    await sendTextMessage(from, 'Bon courage ! Dis-moi comment ça se passe après.').catch(() => {});
  }
}

module.exports = { runSuiviProactif, handleSuiviButton };
