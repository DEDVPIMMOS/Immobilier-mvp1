/**
 * middleware/auth.js
 * Middlewares d'authentification JWT — fail-closed
 */

const { verifyToken } = require('../../services/auth');

function requireAuth(req, res, next) {
  if (!process.env.JWT_SECRET) {
    return res.status(500).json({ error: 'Auth non configurée (JWT_SECRET manquant).' });
  }
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Token manquant. Connexion requise.' });
    }
    const token = authHeader.split(' ')[1];
    const agentId = verifyToken(token);
    if (!agentId) {
      return res.status(401).json({ error: 'Token invalide ou expiré.' });
    }
    req.agentId = agentId;
    return next();
  } catch (_err) {
    return res.status(401).json({ error: 'Token invalide ou expiré.' });
  }
}

function mustHaveAgent(req, res, next) {
  if (!req.agentId) {
    return res.status(401).json({ error: 'Authentification requise.' });
  }
  return next();
}

module.exports = { requireAuth, mustHaveAgent };
