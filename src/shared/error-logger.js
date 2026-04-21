/**
 * error-logger.js — Collecteur d'erreurs centralisé (in-memory, dernières 50)
 */
const errors = [];
const MAX_ERRORS = 50;

module.exports = {
  log(module, err) {
    errors.unshift({
      module,
      message: err.message || String(err),
      line: err.stack?.split('\n')[1]?.trim() || null,
      time: new Date().toISOString()
    });
    if (errors.length > MAX_ERRORS) errors.pop();
    console.error(`[${module}] ${err.message || err}`);
  },

  getAll() { return errors; },

  getRouter() {
    const router = require('express').Router();
    const { requireAdmin } = require('./middleware');
    router.get('/api/health/errors', requireAdmin, (req, res) => res.json(errors));
    return router;
  }
};
