/**
 * cron-health.js — Monitoring état des cron jobs
 */
const cronStatus = new Map();

module.exports = {
  record(jobName, result) {
    cronStatus.set(jobName, {
      lastRun: new Date().toISOString(),
      success: result.success,
      sent: result.sent || 0,
      error: result.error || null
    });
  },

  getStatus() {
    const status = {};
    for (const [name, data] of cronStatus) {
      const ageMs = Date.now() - new Date(data.lastRun).getTime();
      status[name] = { ...data, ageMinutes: Math.round(ageMs / 60000) };
    }
    return status;
  }
};
