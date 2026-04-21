/**
 * notifications.js — Notifications contextuelles WhatsApp (toutes les 2h)
 * CRON : GET /api/cron/notifications
 * Max 5 notifications par exécution. Anti-doublon 48h par alerte par dossier.
 */

const { supabase } = require('../../shared/supabase');
const { sendTextMessage, sendQuickReplyButtons } = require('../whatsapp/client');
const { getAdjustedScore } = require('../scoring/score');
const errorLog = require('../../shared/error-logger');

const MAX_NOTIFS = 5;
const DEDUP_TTL = 48 * 60 * 60 * 1000;
const _sent = new Map();
setInterval(() => { const c = Date.now() - DEDUP_TTL; for (const [k, v] of _sent) { if (v < c) _sent.delete(k); } }, 60 * 60 * 1000);

function isDuplicate(type, id) {
  const key = `${type}_${id}`;
  if (_sent.has(key)) return true;
  _sent.set(key, Date.now());
  return false;
}

// --- ALERTE 1 : Score en baisse ---
async function checkScoreBaisse() {
  const alerts = [];
  const { data: dossiers } = await supabase.from('dossiers_ab')
    .select('id, acquereur_id, bien_id, intention_score, statut, date_derniere_visite')
    .gte('intention_score', 4);
  if (!dossiers) return alerts;

  for (const d of dossiers) {
    const adj = getAdjustedScore({ score_brut: d.intention_score, statut: d.statut, derniere_activite: d.date_derniere_visite });
    if (adj.degradation >= 2 && !isDuplicate('score_baisse', d.id)) {
      const { data: acq } = await supabase.from('acquereurs').select('nom').eq('id', d.acquereur_id).maybeSingle();
      alerts.push({
        type: 'score_baisse', dossierId: d.id, priority: 2,
        msg: `⚠️ Score ${acq?.nom || '?'} en baisse : ${d.intention_score}→${adj.score_ajuste}/10 (inactif ${adj.jours_inactif}j). Relancer ?`,
        buttons: [
          { id: `notif_relance_${d.id}`, title: 'Relancer' },
          { id: `notif_ignore_${d.id}`, title: 'Ignorer' },
        ],
      });
    }
    if (alerts.length >= MAX_NOTIFS) break;
  }
  return alerts;
}

// --- ALERTE 2 : Deadline négociation ---
async function checkDeadlineNego() {
  const alerts = [];
  try {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const { data: dossiers } = await supabase.from('dossiers_ab')
      .select('id, bien_id, nego_ecart, nego_deadline')
      .not('nego_deadline', 'is', null)
      .lte('nego_deadline', tomorrow)
      .not('nego_statut', 'in', '("accord","refus")');
    if (!dossiers) return alerts;

    for (const d of dossiers) {
      if (isDuplicate('deadline_nego', d.id)) continue;
      const { data: bien } = await supabase.from('biens').select('adresse').eq('id', d.bien_id).maybeSingle();
      const ecart = d.nego_ecart ? ` Écart : ${d.nego_ecart.toLocaleString()}€` : '';
      alerts.push({
        type: 'deadline_nego', dossierId: d.id, priority: 1,
        msg: `⏰ Deadline demain : réponse vendeur attendue pour ${bien?.adresse || '?'}.${ecart}`,
        buttons: [
          { id: `notif_appel_${d.id}`, title: 'Appeler vendeur' },
          { id: `notif_reporter_${d.id}`, title: 'Reporter 48h' },
        ],
      });
      if (alerts.length >= MAX_NOTIFS) break;
    }
  } catch (_) {}
  return alerts;
}

// --- ALERTE 3 : Inactivité acquéreur chaud ---
async function checkInactivite() {
  const alerts = [];
  const { data: dossiers } = await supabase.from('dossiers_ab')
    .select('id, acquereur_id, intention_score, statut, date_derniere_visite')
    .gte('intention_score', 7);
  if (!dossiers) return alerts;

  const cutoff10j = Date.now() - 10 * 24 * 60 * 60 * 1000;
  for (const d of dossiers) {
    const lastDate = d.date_derniere_visite ? new Date(d.date_derniere_visite).getTime() : 0;
    if (lastDate > cutoff10j || lastDate === 0) continue;
    if (isDuplicate('inactivite', d.id)) continue;
    const jours = Math.round((Date.now() - lastDate) / 86400000);
    const { data: acq } = await supabase.from('acquereurs').select('nom').eq('id', d.acquereur_id).maybeSingle();
    alerts.push({
      type: 'inactivite', dossierId: d.id, priority: 3,
      msg: `💤 ${acq?.nom || '?'} est chaud (score ${d.intention_score}) mais inactif depuis ${jours} jours`,
      buttons: [
        { id: `notif_relance_${d.id}`, title: 'Relancer' },
        { id: `notif_ignore_${d.id}`, title: 'Voir dossier' },
      ],
    });
    if (alerts.length >= MAX_NOTIFS) break;
  }
  return alerts;
}

// --- ALERTE 4 : Proprio silencieux (pas de CR vendeur 14j+) ---
async function checkProprioSilencieux() {
  const alerts = [];
  const cutoff14j = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();

  const { data: biens } = await supabase.from('biens').select('id, adresse').limit(50);
  if (!biens) return alerts;

  for (const bien of biens) {
    if (isDuplicate('proprio_silencieux', bien.id)) continue;
    const { data: events } = await supabase.from('timeline_events')
      .select('id').eq('bien_id', bien.id)
      .in('type_event', ['cr_vendeur_hebdo_envoye', 'cr_vendeur'])
      .gte('date_event', cutoff14j).limit(1);
    if (events && events.length > 0) continue;

    // Vérifier qu'il y a au moins un dossier (bien actif)
    const { count } = await supabase.from('dossiers_ab').select('id', { count: 'exact', head: true }).eq('bien_id', bien.id);
    if (!count || count === 0) continue;

    const jours = 14;
    alerts.push({
      type: 'proprio_silencieux', dossierId: bien.id, priority: 4,
      msg: `📋 ${bien.adresse} : aucun rapport envoyé au propriétaire depuis ${jours}+ jours`,
      buttons: [
        { id: `notif_rapport_${bien.id}`, title: 'Générer rapport' },
        { id: `notif_ignore_${bien.id}`, title: 'Ignorer' },
      ],
    });
    if (alerts.length >= 3) break;
  }
  return alerts;
}

// --- MAIN ---
async function runNotifications() {
  if (!supabase) return { success: false, sent: 0, error: 'Supabase non configuré' };
  const agentPhone = (process.env.WHATSAPP_AGENT_PHONE || '').trim();
  if (!agentPhone) return { success: false, sent: 0, error: 'WHATSAPP_AGENT_PHONE manquant' };

  let allAlerts = [];
  try { allAlerts.push(...await checkDeadlineNego()); } catch (e) { errorLog.log('notifications', e); }
  try { allAlerts.push(...await checkScoreBaisse()); } catch (e) { errorLog.log('notifications', e); }
  try { allAlerts.push(...await checkInactivite()); } catch (e) { errorLog.log('notifications', e); }
  try { allAlerts.push(...await checkProprioSilencieux()); } catch (e) { errorLog.log('notifications', e); }

  // Trier par priorité, limiter à MAX_NOTIFS
  allAlerts.sort((a, b) => a.priority - b.priority);
  const toSend = allAlerts.slice(0, MAX_NOTIFS);

  let sent = 0;
  for (const alert of toSend) {
    try {
      await sendTextMessage(agentPhone, alert.msg);
      if (alert.buttons) {
        await sendQuickReplyButtons(agentPhone, 'Action ?', alert.buttons);
      }
      sent++;
    } catch (err) { errorLog.log('notifications', err); }
  }

  console.log(`[Notifications] ${sent}/${toSend.length} envoyées (${allAlerts.length} détectées)`);
  return { success: true, sent, total: allAlerts.length, alerts: toSend.map(a => ({ type: a.type, msg: a.msg })) };
}

// Exporté aussi pour le briefing matin
async function getActiveAlerts() {
  const alerts = [];
  try { alerts.push(...await checkDeadlineNego()); } catch (_) {}
  try { alerts.push(...await checkScoreBaisse()); } catch (_) {}
  try { alerts.push(...await checkInactivite()); } catch (_) {}
  return alerts.sort((a, b) => a.priority - b.priority).slice(0, 5);
}

module.exports = { runNotifications, getActiveAlerts };
