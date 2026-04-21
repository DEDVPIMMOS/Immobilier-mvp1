/**
 * src/shared/middleware.js
 * Middlewares partagés (admin secret, etc.)
 */

function requireAdmin(req, res, next) {
  const secret = req.headers['x-admin-secret'];
  if (!secret || secret !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  next();
}

/**
 * Pour les endpoints cron déclenchés par un service externe.
 * Accepte au choix :
 *   - header X-Admin-Secret = ADMIN_SECRET (usage humain / debug)
 *   - query ?token=        = CRON_TOKEN   (usage cron externe, évite de partager ADMIN_SECRET)
 */
function requireCronAuth(req, res, next) {
  const headerSecret = req.headers['x-admin-secret'];
  const adminOk = headerSecret && headerSecret === process.env.ADMIN_SECRET;

  const queryToken = req.query?.token;
  const cronOk = process.env.CRON_TOKEN && queryToken === process.env.CRON_TOKEN;

  if (!adminOk && !cronOk) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  next();
}

module.exports = { requireAdmin, requireCronAuth };
