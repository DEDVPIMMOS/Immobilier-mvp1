/**
 * routes/index.js
 * Routeur central — agrège tous les modules
 */

const express = require('express');
const router = express.Router();
const { requireAuth, mustHaveAgent } = require('../middleware/auth');

// Routes publiques (pages HTML + health/cron + webhooks WhatsApp + leads intake)
router.use(require('./pages'));
router.use(require('../modules/cron/health'));
router.use(require('../modules/whatsapp/routes'));
router.use(require('../modules/leads/intake'));
router.use(require('../modules/snapss/short-route')); // GET /w/:code → deep-link WhatsApp (shortener conservé mais PLUS utilisé par le recap)

// Dialer Twilio snapss (webhooks publics signés + /api/calls protégé X-Admin-Secret)
router.use(require('../modules/dialer/routes'));

// Auth (publique, gère sa propre auth)
router.use(require('../modules/auth/auth'));

// Upload & Jobs (gère sa propre auth sur certaines routes)
router.use(require('../modules/pipeline/upload'));

// Upload photos via lien WhatsApp sécurisé (public — token 24h)
router.use(require('../modules/upload'));

// CRM protégé
router.use(requireAuth, mustHaveAgent, require('../modules/crm/actions'));
router.use(requireAuth, mustHaveAgent, require('../modules/crm/biens'));
router.use(requireAuth, mustHaveAgent, require('../modules/crm/acquereurs'));
router.use(requireAuth, mustHaveAgent, require('../modules/crm/dossiers-ab'));
router.use(requireAuth, mustHaveAgent, require('../modules/crm/matchmaker'));
router.use(requireAuth, mustHaveAgent, require('../modules/crm/matchmaker-interne'));
router.use(requireAuth, mustHaveAgent, require('../modules/crm/preferences'));

// Analytics
router.use(requireAuth, mustHaveAgent, require('../modules/analytics/analytics'));

// Import CSV (migration CRM)
router.use(requireAuth, mustHaveAgent, require('../modules/import/import'));

// Admin (préfixe /api/mvp2, chemins courts dans le fichier)
router.use('/api/mvp2', requireAuth, mustHaveAgent, require('../modules/auth/admin'));

// Legacy (vide ou stubs)
router.use(require('./mvp2'));

module.exports = router;
