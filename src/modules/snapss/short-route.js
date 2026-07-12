/**
 * snapss/short-route.js — Redirecteur public du shortener maison.
 * GET /w/:code → 302 vers le wa.me complet correspondant (cliqué depuis WhatsApp mobile).
 * Route PUBLIQUE (aucune auth) : montée dans la section publique de routes/index.js, AVANT
 * le catch-all 404. Code inconnu/expiré → 404 sobre en texte brut.
 *
 * Sécurité : (1) le target contient le tel + le pitch du prospect → rate-limit par IP contre
 * l'énumération ; (2) double garde anti open-redirect (WA_RE) même si une cible non-wa.me se
 * retrouvait en base ; (3) Cache-Control no-store (lien éphémère 7 j).
 */

const express = require('express');
const router = express.Router();
const { resolveShortLink, WA_RE } = require('./shortener');

router.get('/w/:code', async (req, res) => {
  // Throttle anti-énumération : réutilise le rate-limiter global si dispo (server.js), sinon no-op.
  const rl = req.app && req.app.locals && req.app.locals.rateLimit;
  if (typeof rl === 'function') {
    const ip = req.ip || (req.connection && req.connection.remoteAddress) || 'unknown';
    if (rl(`short:${ip}`, 60, 60 * 1000)) {
      return res.status(429).type('text/plain; charset=utf-8').send('Trop de requêtes, réessaie dans un instant.');
    }
  }

  let target = null;
  try { target = await resolveShortLink(req.params.code); }
  catch (e) { console.error('[short-route] resolve KO:', e.message); }

  if (!target || !WA_RE.test(target)) {
    return res.status(404).type('text/plain; charset=utf-8').send('Lien expiré ou introuvable.');
  }
  // 302 (temporaire) + no-store : le lien est éphémère, on ne veut pas de cache durable.
  res.setHeader('Cache-Control', 'no-store');
  return res.redirect(302, target);
});

module.exports = router;
