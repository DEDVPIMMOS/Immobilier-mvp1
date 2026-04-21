/**
 * middleware/auth.js
 * Middlewares d'authentification JWT
 */

const { verifyToken } = require('../../services/auth');

/**
 * Middleware d'authentification optionnel
 * Vérifie le JWT Bearer token et l'attache à req.agentId
 * Si AUTH_DISABLED=true, passe sans vérification
 */
function requireAuth(req, res, next) {
  const authDisabled = process.env.AUTH_DISABLED === 'true' || process.env.AUTH_DISABLED === '1';
  if (authDisabled || !process.env.JWT_SECRET) {
    req.agentId = null;
    return next();
  }

  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Token manquant. Connexion requise.' });
    }
    const token = authHeader.split(' ')[1];
    req.agentId = verifyToken(token);
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Token invalide ou expiré.' });
  }
}

/**
 * Middleware qui exige un agentId (authentification obligatoire)
 * À utiliser après requireAuth pour bloquer les accès non authentifiés
 */
function mustHaveAgent(req, res, next) {
  if (process.env.AUTH_DISABLED === 'true' || process.env.AUTH_DISABLED === '1' || !process.env.JWT_SECRET) {
    return next();
  }
  if (req.agentId) {
    return next();
  }
  return res.status(401).json({ error: 'Authentification requise.' });
}

module.exports = { requireAuth, mustHaveAgent };
