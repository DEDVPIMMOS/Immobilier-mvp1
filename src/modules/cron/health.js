/**
 * routes/health.js
 * Health check endpoints
 */

const express = require('express');
const router = express.Router();
const { requireAdmin, requireCronAuth } = require('../../shared/middleware');

/**
 * GET /health — Vérification complète (DB + services externes)
 */
router.get('/health', async (req, res) => {
  const { supabase } = req.app.locals;
  const health = {
    status: 'ok',
    timestamp: new Date().toISOString(),
    version: 'mvp2',
    database: 'unknown',
    services: { supabase: false, groq: false },
  };

  try {
    if (supabase) {
      const { data, error } = await supabase.from('acquereurs').select('id').limit(1);
      health.database = error ? 'error' : 'connected';
      health.services.supabase = !error;
    } else {
      health.database = 'not_configured';
    }
    health.services.groq = !!process.env.GROQ_API_KEY;

    if (health.database === 'error') health.status = 'degraded';
    res.json(health);
  } catch (err) {
    health.status = 'error';
    health.database = 'error';
    res.status(500).json(health);
  }
});

/**
 * GET /api/health — État des API keys au démarrage
 */
router.get('/api/health', (req, res) => {
  const { supabase } = req.app.locals;
  res.json({
    ok: true,
    supabase: !!supabase,
    groq: !!process.env.GROQ_API_KEY,
    deepgram: !!process.env.DEEPGRAM_API_KEY,
    assemblyai: !!process.env.ASSEMBLYAI_API_KEY,
  });
});

const cronHealth = require('./cron-health');

/**
 * GET /api/cron/suivi-proactif — Déclenchable par Railway cron ou service externe
 */
router.get('/api/cron/suivi-proactif', requireCronAuth, async (req, res) => {
  try {
    const { runSuiviProactif } = require('./suivi-proactif');
    const result = await runSuiviProactif();
    cronHealth.record('suivi-proactif', result);
    return res.json({ success: true, ...result });
  } catch (err) {
    console.error('[CRON] suivi-proactif erreur:', err.message);
    cronHealth.record('suivi-proactif', { success: false, error: err.message });
    return res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/cron/morning-briefing — Briefing du matin WhatsApp
 */
router.get('/api/cron/morning-briefing', requireCronAuth, async (req, res) => {
  try {
    const { runMorningBriefing } = require('./morning-briefing');
    const result = await runMorningBriefing();
    cronHealth.record('morning-briefing', result);
    return res.json(result);
  } catch (err) {
    console.error('[CRON] morning-briefing erreur:', err.message);
    cronHealth.record('morning-briefing', { success: false, error: err.message });
    return res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/cron/calendar-check — Détecte visites terminées → WhatsApp
 */
router.get('/api/cron/calendar-check', requireCronAuth, async (req, res) => {
  try {
    const { runCalendarCheck } = require('./calendar-trigger');
    const result = await runCalendarCheck();
    cronHealth.record('calendar-check', result);
    return res.json(result);
  } catch (err) {
    console.error('[CRON] calendar-check erreur:', err.message);
    cronHealth.record('calendar-check', { success: false, error: err.message });
    return res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/cron/cr-vendeur-hebdo — CR vendeur automatique hebdomadaire
 */
router.get('/api/cron/cr-vendeur-hebdo', requireCronAuth, async (req, res) => {
  try {
    const { runCrVendeurHebdo } = require('./cr-vendeur-hebdo');
    const result = await runCrVendeurHebdo();
    cronHealth.record('cr-vendeur-hebdo', result);
    return res.json(result);
  } catch (err) {
    console.error('[CRON] cr-vendeur-hebdo erreur:', err.message);
    cronHealth.record('cr-vendeur-hebdo', { success: false, error: err.message });
    return res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/cron/notifications — Notifications contextuelles (toutes les 2h)
 */
router.get('/api/cron/notifications', requireCronAuth, async (req, res) => {
  try {
    const { runNotifications } = require('./notifications');
    const result = await runNotifications();
    cronHealth.record('notifications', result);
    return res.json(result);
  } catch (err) {
    console.error('[CRON] notifications erreur:', err.message);
    cronHealth.record('notifications', { success: false, error: err.message });
    return res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/cron/sync-snapss — Synchro leads Snapss (GET /leads) → table prospects
 */
router.get('/api/cron/sync-snapss', requireCronAuth, async (req, res) => {
  try {
    const { syncLeads } = require('../snapss');
    const result = await syncLeads();
    cronHealth.record('sync-snapss', { success: true, ...result });
    return res.json({ success: true, ...result });
  } catch (err) {
    console.error('[CRON] sync-snapss erreur:', err.message);
    cronHealth.record('sync-snapss', { success: false, error: err.message });
    return res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/health/crons — État de tous les cron jobs
 */
router.get('/api/health/crons', requireAdmin, (req, res) => {
  res.json(cronHealth.getStatus());
});

/**
 * POST /api/admin/trigger-relance — Déclenchement manuel du suivi proactif
 * Usage démo : force l'exécution de runSuiviProactif sans attendre le cron 9h00.
 */
router.post('/api/admin/trigger-relance', requireAdmin, async (req, res) => {
  try {
    const { runSuiviProactif } = require('./suivi-proactif');
    const result = await runSuiviProactif();
    cronHealth.record('suivi-proactif', result);
    return res.json({ success: true, triggered_by: 'admin', ...result });
  } catch (err) {
    console.error('[ADMIN] trigger-relance erreur:', err.message);
    cronHealth.record('suivi-proactif', { success: false, error: err.message });
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
