/**
 * api-tracker.js — Tracking coûts API (in-memory, depuis dernier déploiement)
 */
const usage = {
  groq: { calls: 0, tokens_in: 0, tokens_out: 0 },
  deepgram: { calls: 0, seconds: 0 },
  tavily: { calls: 0 },
  whatsapp: { sent: 0, received: 0 }
};
const _startTime = new Date().toISOString();

module.exports = {
  track(service, data = {}) {
    if (!usage[service]) usage[service] = { calls: 0 };
    usage[service].calls++;
    if (data.tokens_in) usage[service].tokens_in = (usage[service].tokens_in || 0) + data.tokens_in;
    if (data.tokens_out) usage[service].tokens_out = (usage[service].tokens_out || 0) + data.tokens_out;
    if (data.seconds) usage[service].seconds = (usage[service].seconds || 0) + data.seconds;
    if (data.sent) usage[service].sent = (usage[service].sent || 0) + 1;
    if (data.received) usage[service].received = (usage[service].received || 0) + 1;
  },

  getUsage() {
    return {
      ...usage,
      estimated_cost: {
        groq: '$' + ((usage.groq.tokens_in + usage.groq.tokens_out) / 1000000 * 0.27).toFixed(4),
        deepgram: '$' + (usage.deepgram.seconds / 3600 * 0.0043).toFixed(4),
        tavily: '$' + (usage.tavily.calls * 0.001).toFixed(4)
      },
      since: _startTime
    };
  },

  getRouter() {
    const router = require('express').Router();
    const { requireAdmin } = require('./middleware');
    router.get('/api/health/costs', requireAdmin, (req, res) => res.json(module.exports.getUsage()));
    return router;
  }
};
