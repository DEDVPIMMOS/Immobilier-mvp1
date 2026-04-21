/**
 * Liens magiques — onboarding agents fluide
 * Token valide 24h, utilisé pour première connexion sans mot de passe
 */
const jwt = require('jsonwebtoken');

const MAGIC_EXPIRY = '24h';

/**
 * Génère un token magique pour un agent (valide 24h)
 * @param {string} agentId - UUID de l'agent
 * @returns {string} Token JWT (payload: { agentId, type: 'magic' })
 */
function generateMagicToken(agentId) {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET manquant');
  return jwt.sign({ agentId, type: 'magic' }, secret, { expiresIn: MAGIC_EXPIRY });
}

/**
 * Vérifie un token magique et retourne l'agentId
 * @param {string} token - Token JWT magique
 * @returns {string} agentId
 * @throws {Error} Si token invalide ou expiré
 */
function verifyMagicToken(token) {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET manquant');
  const decoded = jwt.verify(token, secret);
  if (!decoded?.agentId || decoded.type !== 'magic') {
    throw new Error('Token magique invalide');
  }
  return decoded.agentId;
}

module.exports = { generateMagicToken, verifyMagicToken };
