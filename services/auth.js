/**
 * Service d'authentification — JWT + bcrypt
 * Inscription, connexion, vérification token
 */
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');

const SALT_ROUNDS = 10;
const TOKEN_EXPIRY = '7d';

/**
 * Hash un mot de passe avec bcrypt
 * @param {string} password - Mot de passe en clair
 * @returns {Promise<string>} Hash bcrypt
 */
async function hashPassword(password) {
  return bcrypt.hash(String(password), SALT_ROUNDS);
}

/**
 * Vérifie un mot de passe contre un hash
 * @param {string} password - Mot de passe en clair
 * @param {string} hash - Hash bcrypt
 * @returns {Promise<boolean>}
 */
async function verifyPassword(password, hash) {
  return bcrypt.compare(String(password), hash);
}

/**
 * Génère un JWT pour un agent
 * @param {string} agentId - UUID de l'agent
 * @returns {string} Token JWT
 */
function generateToken(agentId) {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET manquant');
  }
  return jwt.sign({ agentId }, secret, { expiresIn: TOKEN_EXPIRY });
}

/**
 * Vérifie un token JWT et retourne l'agentId
 * @param {string} token - Token JWT
 * @returns {string} agentId
 * @throws {Error} Si token invalide ou expiré
 */
function verifyToken(token) {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET manquant');
  }
  const decoded = jwt.verify(token, secret);
  if (!decoded?.agentId) {
    throw new Error('Token invalide');
  }
  return decoded.agentId;
}

module.exports = { hashPassword, verifyPassword, generateToken, verifyToken };
