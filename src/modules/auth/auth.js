/**
 * routes/auth.js
 * Routes d'authentification et gestion agents
 */

const express = require('express');
const router = express.Router();
const { hashPassword, verifyPassword, generateToken } = require('../../../services/auth');
const { generateMagicToken, verifyMagicToken } = require('../../../services/magic-link');
const { requireAuth } = require('../../middleware/auth');

/**
 * POST /api/auth/register — Inscription nouvel agent
 */
router.post('/api/auth/register', async (req, res) => {
  const { supabase } = req.app.locals;
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  if (!process.env.JWT_SECRET) return res.status(503).json({ error: 'JWT_SECRET non configuré.' });

  const rl = req.app.locals.rateLimit;
  if (rl && rl('auth_register_' + (req.ip || 'unknown'), 5, 15 * 60 * 1000)) {
    return res.status(429).json({ error: 'Trop de tentatives. Réessayez dans 15 minutes.' });
  }

  const { email, password, nom, telephone, agence_nom } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'Email et mot de passe requis.' });

  const emailTrim = String(email).trim().toLowerCase();
  const pass = String(password);
  if (pass.length < 6) return res.status(400).json({ error: 'Mot de passe min. 6 caractères.' });

  try {
    const { data: existing } = await supabase.from('agents').select('id').eq('email', emailTrim).maybeSingle();
    if (existing) return res.status(400).json({ error: 'Cet email est déjà utilisé.' });

    const passwordHash = await hashPassword(pass);
    const { data: agent, error } = await supabase
      .from('agents')
      .insert({
        email: emailTrim,
        password_hash: passwordHash,
        nom: nom?.trim() || null,
        telephone: telephone?.trim() || null,
        agence_nom: agence_nom?.trim() || null,
      })
      .select('id, email, nom, telephone, agence_nom, created_at')
      .single();

    if (error) throw error;

    const token = generateToken(agent.id);
    console.log('[AUTH] Inscription:', emailTrim.replace(/(.{2}).*@/, '$1***@'));

    return res.json({
      success: true,
      token,
      agent: { id: agent.id, email: agent.email, nom: agent.nom },
    });
  } catch (err) {
    console.error('[AUTH] Register error:', err);
    return res.status(500).json({ error: err.message || 'Erreur inscription.' });
  }
});

/**
 * POST /api/auth/login — Connexion agent
 */
router.post('/api/auth/login', async (req, res) => {
  const { supabase } = req.app.locals;
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  if (!process.env.JWT_SECRET) return res.status(503).json({ error: 'JWT_SECRET non configuré.' });

  const rl = req.app.locals.rateLimit;
  if (rl && rl('auth_login_' + (req.ip || 'unknown'), 5, 15 * 60 * 1000)) {
    return res.status(429).json({ error: 'Trop de tentatives. Réessayez dans 15 minutes.' });
  }

  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'Email et mot de passe requis.' });

  const emailTrim = String(email).trim().toLowerCase();

  try {
    const { data: agent, error } = await supabase
      .from('agents')
      .select('id, email, nom, password_hash')
      .eq('email', emailTrim)
      .single();

    if (error || !agent) return res.status(401).json({ error: 'Email ou mot de passe incorrect.' });

    const ok = await verifyPassword(password, agent.password_hash);
    if (!ok) return res.status(401).json({ error: 'Email ou mot de passe incorrect.' });

    const token = generateToken(agent.id);
    console.log('[AUTH] Connexion:', emailTrim.replace(/(.{2}).*@/, '$1***@'));

    return res.json({
      token,
      agent: { id: agent.id, email: agent.email, nom: agent.nom },
    });
  } catch (err) {
    console.error('[AUTH] Login error:', err);
    return res.status(500).json({ error: err.message || 'Erreur connexion.' });
  }
});

/**
 * GET /api/auth/me — Récupérer profil agent connecté
 */
router.get('/api/auth/me', requireAuth, async (req, res) => {
  const { supabase } = req.app.locals;
  if (!req.agentId) return res.status(401).json({ error: 'Non authentifié.' });
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });

  try {
    const { data: agent, error } = await supabase
      .from('agents')
      .select('id, email, nom, telephone, agence_nom, created_at')
      .eq('id', req.agentId)
      .single();

    if (error || !agent) return res.status(404).json({ error: 'Agent introuvable.' });

    return res.json(agent);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/auth/logout — Déconnexion (côté client supprime le token)
 */
router.post('/api/auth/logout', (req, res) => {
  res.json({ success: true });
});

/**
 * GET /api/auth/magic-login?token=xxx — Connexion via lien magique
 */
router.get('/api/auth/magic-login', async (req, res) => {
  const rl = req.app.locals.rateLimit;
  if (rl && rl('auth_magic_' + (req.ip || 'unknown'), 5, 15 * 60 * 1000)) {
    return res.status(429).json({ error: 'Trop de tentatives. Réessayez dans 15 minutes.' });
  }

  const token = req.query.token;
  if (!token) return res.status(400).json({ error: 'Token manquant.' });

  try {
    const agentId = verifyMagicToken(token);
    const jwtToken = generateToken(agentId);
    return res.json({ token: jwtToken, needs_password: true });
  } catch (err) {
    console.warn('[AUTH] Magic token invalide:', err.message);
    return res.status(401).json({ error: 'Lien expiré ou invalide.' });
  }
});

/**
 * POST /api/auth/set-password — Définir/changer mot de passe
 */
router.post('/api/auth/set-password', requireAuth, async (req, res) => {
  const { supabase } = req.app.locals;
  if (!req.agentId || !supabase) return res.status(401).json({ error: 'Non authentifié.' });

  const { password } = req.body || {};
  if (!password || String(password).length < 6) {
    return res.status(400).json({ error: 'Mot de passe min. 6 caractères.' });
  }

  try {
    const hash = await hashPassword(password);
    const { error } = await supabase
      .from('agents')
      .update({ password_hash: hash })
      .eq('id', req.agentId);

    if (error) throw error;
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/admin/create-agent — Admin uniquement : créer agent + lien magique
 * Protégé par ADMIN_SECRET (header X-Admin-Secret ou body.admin_secret)
 */
router.post('/api/admin/create-agent', async (req, res) => {
  const { supabase } = req.app.locals;
  const adminSecret = req.headers['x-admin-secret'] || req.body?.admin_secret;

  // Rate limit : 5 tentatives par IP par 15 min
  const rl = req.app.locals.rateLimit;
  if (rl && rl('admin_' + (req.ip || 'unknown'), 5, 15 * 60 * 1000)) {
    return res.status(429).json({ error: 'Trop de tentatives. Réessayez dans 15 minutes.' });
  }
  if (!process.env.ADMIN_SECRET || adminSecret !== process.env.ADMIN_SECRET) {
    console.warn('[ADMIN] Tentative create-agent sans secret valide');
    return res.status(403).json({ error: 'Accès administrateur requis.' });
  }

  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });

  const { email, nom, telephone, agence_nom } = req.body || {};
  if (!email) return res.status(400).json({ error: 'Email requis.' });

  const emailTrim = String(email).trim().toLowerCase();
  const tempPassword = require('crypto').randomBytes(8).toString('hex');

  try {
    const { data: existing } = await supabase
      .from('agents')
      .select('id')
      .eq('email', emailTrim)
      .maybeSingle();

    if (existing) return res.status(400).json({ error: 'Cet email existe déjà.' });

    const passwordHash = await hashPassword(tempPassword);
    const { data: agent, error } = await supabase
      .from('agents')
      .insert({
        email: emailTrim,
        password_hash: passwordHash,
        nom: nom?.trim() || null,
        telephone: telephone?.trim() || null,
        agence_nom: agence_nom?.trim() || null,
      })
      .select('id, email, nom, created_at')
      .single();

    if (error) throw error;

    const magicToken = generateMagicToken(agent.id);
    const baseUrl = process.env.APP_URL || req.protocol + '://' + req.get('host');
    const magicLink = `${baseUrl}/login.html?token=${encodeURIComponent(magicToken)}`;

    console.log('[ADMIN] Agent créé:', emailTrim.replace(/(.{2}).*@/, '$1***@'));

    return res.json({
      success: true,
      agent: { id: agent.id, email: agent.email, nom: agent.nom },
      magic_link: magicLink,
    });
  } catch (err) {
    console.error('[ADMIN] create-agent error:', err);
    return res.status(500).json({ error: err.message || 'Erreur création agent.' });
  }
});

module.exports = router;
