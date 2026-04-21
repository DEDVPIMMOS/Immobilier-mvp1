/**
 * routes/mvp2.js
 * Routes CRM Dashboard MVP2
 * 
 * PHASE 2 - STRUCTURE CIBLE
 * 
 * Ce fichier contiendra 26 routes extraites depuis server.js :
 * 
 * - GET /api/mvp2/diagnostic
 * - POST /api/mvp2/backfill-acquereur-ids
 * - POST /api/mvp2/seed-action
 * - GET /api/mvp2/actions
 * - GET /api/mvp2/acquereurs
 * - GET /api/mvp2/acquereurs/export
 * - GET /api/mvp2/biens
 * - GET /api/mvp2/bien/:id/diagnostic
 * - GET /api/mvp2/bien/:id/cr-j7
 * - GET /api/mvp2/bien/:id
 * - GET /api/mvp2/dossier/:id
 * - POST /api/mvp2/dossier/:id/event
 * - PATCH /api/mvp2/dossier/:id
 * - GET /api/mvp2/dossier/:id/timeline
 * - GET /api/mvp2/tags
 * - GET /api/mvp2/acquereur/:id/tags
 * - POST /api/mvp2/acquereur/:id/tags
 * - GET /api/mvp2/acquereur/:id/score-history
 * - GET /api/mvp2/acquereur/:id
 * - GET /api/mvp2/stats
 * - GET /api/mvp2/analytics
 * - GET /api/mvp2/priorites
 * - POST /api/mvp2/generer-relance
 * - GET /api/mvp2/predictions/:acquereur_id
 * - GET /api/mvp2/recommendations/:acquereur_id
 * - PATCH /api/mvp2/action/:id
 * 
 * STATUS ACTUEL : Routes restent dans server.js
 * TODO Phase 2.2 : Migration complète vers ce fichier
 * 
 * Pour l'instant, ce router renvoie 503 pour forcer l'utilisation des routes server.js
 */

const express = require('express');
const router = express.Router();

// Placeholder pour migration future
router.all('*', (req, res) => {
  res.status(503).json({
    error: 'Routes MVP2 en cours de migration. Utilisez les routes /api/mvp2/* depuis server.js.',
  });
});

module.exports = router;
