require('./src/shared/log-buffer');
require("./instrument.js");
const { requireAdmin } = require('./src/shared/middleware');
require('dotenv').config();

// ——— Guards sécurité démarrage ———
if (process.env.AUTH_DISABLED === 'true') {
  console.warn('⚠️  AUTH_DISABLED=true détecté — ne jamais utiliser en production');
}
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  console.error('FATAL: JWT_SECRET manquant ou < 32 chars. Arrêt.');
  process.exit(1);
}
if (!process.env.ADMIN_SECRET || process.env.ADMIN_SECRET.length < 16) {
  console.warn('⚠️  ADMIN_SECRET manquant ou < 16 chars');
}

// Clés API chargées depuis .env — aucun fallback en dur
// Voir .env.example pour la liste complète des variables requises

function cleanEnv(val) {
  if (!val) return val;
  let s = String(val).trim();
  const quotes = ['"', "'", '`', '\u201c', '\u201d', '\u2018', '\u2019'];
  while (s.length >= 2 && quotes.includes(s[0]) && quotes.includes(s[s.length - 1])) {
    s = s.slice(1, -1).trim();
  }
  return s;
}
console.log('🔑 GROQ key:', process.env.GROQ_API_KEY ? 'Présente' : 'MANQUANTE');
const ENV_KEYS = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'GROQ_API_KEY', 'DEEPGRAM_API_KEY', 'ASSEMBLYAI_API_KEY'];
ENV_KEYS.forEach((key) => {
  const raw = process.env[key];
  if (raw) { process.env[key] = cleanEnv(raw); console.log(`✓ ${key}: OK`); }
  else { console.log(`✗ ${key}: ABSENT`); }
});

// Twilio (dialer snapss) — optionnel : rien = dialer désactivé, config partielle = fail fast
const TWILIO_KEYS = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_NUMBER_FR', 'TWILIO_NUMBER_UK'];
TWILIO_KEYS.forEach((key) => { if (process.env[key]) process.env[key] = cleanEnv(process.env[key]); });
const _twilioPresent = TWILIO_KEYS.filter((k) => process.env[k]);
if (_twilioPresent.length > 0 && _twilioPresent.length < TWILIO_KEYS.length) {
  console.error('FATAL: config Twilio incomplète — manquantes : ' + TWILIO_KEYS.filter((k) => !process.env[k]).join(', ') + '. Arrêt.');
  process.exit(1);
}
if (_twilioPresent.length === 0) console.warn('[CONFIG] ⚠️  Vars Twilio absentes — dialer désactivé (routes /api/calls → 503)');

const express = require('express');
const path = require('path');
const fs = require('fs');
const { supabase } = require('./src/shared/supabase');

const app = express();
const PORT = process.env.PORT || 3000;

// Expose supabase + rateLimit via app.locals pour les routers modulaires
app.locals.supabase = supabase;

// Rate limiting (sans package externe)
const _rateLimits = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const entry = _rateLimits.get(key) || { count: 0, resetAt: now + windowMs };
  if (now > entry.resetAt) { entry.count = 0; entry.resetAt = now + windowMs; }
  entry.count++;
  _rateLimits.set(key, entry);
  return entry.count > max;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of _rateLimits.entries()) { if (now > v.resetAt) _rateLimits.delete(k); } }, 30 * 60 * 1000);
app.locals.rateLimit = rateLimit;

// Dossiers stockage
const AUDIO_BUCKET = path.join(__dirname, 'storage', 'audio');
[path.join(__dirname, 'data'), AUDIO_BUCKET].forEach((dir) => { if (!fs.existsSync(dir)) { fs.mkdirSync(dir, { recursive: true }); console.log('Créé:', dir); } });

// Headers de sécurité
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Sécurité HTTP headers + CORS
const helmet = require('helmet');
const cors = require('cors');
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      ...helmet.contentSecurityPolicy.getDefaultDirectives(),
      'script-src': ["'self'", "'unsafe-inline'", 'https://unpkg.com', 'https://cdnjs.cloudflare.com'],
      'style-src':  ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      'font-src':   ["'self'", 'https://fonts.gstatic.com', 'data:'],
      'img-src':    ["'self'", 'data:', 'https:'],
    },
  },
}));
app.use(cors({
  origin: [
    'https://immos.tech',
    process.env.APP_URL,
    'http://localhost:3000'
  ].filter(Boolean),
  credentials: true
}));

// Capture raw body pour vérification signature webhook WhatsApp
app.use('/webhook/whatsapp', express.json({
  verify: (req, res, buf) => { req.rawBody = buf; }
}));
app.use(express.json());
// Timeout adaptatif : 30s dashboard, 10 min upload/transcription
app.use((req, res, next) => {
  const isHeavy = req.path.includes('/upload') || req.path.includes('/job') || req.path.includes('/transcri');
  const ms = isHeavy ? 600000 : 30000;
  req.setTimeout(ms);
  res.setTimeout(ms, () => { if (!res.headersSent) res.status(504).json({ error: 'Délai dépassé, réessayez.' }); });
  next();
});
app.use('*.html', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});
app.get('/favicon.ico', (req, res) => res.status(204).end());
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'landing.html')));
// Pages HTML publiques — servies AVANT les routes auth
app.get('/crm', (req, res) => res.sendFile(path.join(__dirname, 'public', 'crm.html')));
app.get('/crm.html', (req, res) => res.sendFile(path.join(__dirname, 'public', 'crm.html')));
app.get('/landing', (req, res) => res.sendFile(path.join(__dirname, 'public', 'landing.html')));
app.get('/landing.html', (req, res) => res.redirect(301, '/landing'));
app.use(express.static(path.join(__dirname, 'public')));
// Audio servi via endpoint authentifié (plus de static)
app.get('/api/files/audio/:filename', (req, res) => {
  const filename = path.basename(req.params.filename); // empêche path traversal
  const filePath = path.join(AUDIO_BUCKET, filename);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Fichier introuvable.' });
  res.sendFile(filePath);
});

// ——— Error logger + API cost tracker ———
app.use(require('./src/shared/error-logger').getRouter());
app.use(require('./src/shared/api-tracker').getRouter());

// ——— Debug : buffer circulaire des logs ———
app.get('/api/health/logs', requireAdmin, (_req, res) => {
  res.json(require('./src/shared/log-buffer').getBuffer());
});

// ——— Routeur central (toutes les routes) ———
app.use(require('./src/routes/index'));

// ——— 404 catch-all (pages HTML) ———
app.use((req, res, next) => {
  if (req.path.startsWith('/api/') || req.path.startsWith('/files/')) return next();
  if (req.accepts('html')) return res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
  next();
});
app.use('/api', (req, res) => { res.status(404).json({ error: 'Route API introuvable : ' + req.method + ' ' + req.path }); });

// Error handlers
app.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Fichier trop volumineux (max 500 Mo).' });
  next(err);
});
app.use((err, req, res, next) => {
  console.error('❌ [EXPRESS] Erreur non gérée:', err?.message || err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
});

// Anti-crash
process.on('uncaughtException', (err) => { console.error('🔥 [UNCAUGHT EXCEPTION]', err?.message || err); });
process.on('unhandledRejection', (reason) => { console.error('🔥 [UNHANDLED REJECTION]', reason?.message || reason); });

// Nettoyage jobs orphelins (bloqués > 30 min)
async function cleanOrphanJobs() {
  if (!supabase) return;
  const cutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const { data, error } = await supabase.from('jobs')
    .update({ status: 'erreur', error_message: 'Traitement interrompu (timeout serveur). Réessayez.', updated_at: new Date().toISOString() })
    .in('status', ['en cours', 'rédaction', 'analyse', 'transcription', 'nettoyage', 'TRANSCRIBING', 'CLEANING', 'WRITING'])
    .lt('updated_at', cutoff).select();
  if (error) console.error('❌ cleanOrphanJobs:', error.message);
  else if (data?.length > 0) console.warn('[cleanOrphan] ' + data.length + ' job(s) marqués FAILED');
}
setInterval(cleanOrphanJobs, 60 * 60 * 1000);
cleanOrphanJobs();

// Scheduler relances WhatsApp
const { startScheduler } = require('./src/modules/whatsapp/scheduler');
startScheduler();

// Cron RDV Snapss (rappel H-5min + briefing matinal, multi-closer). Désactivable via RDV_CRON=off.
try { require('./src/modules/snapss/rdv-cron').startRdvCron(); }
catch (e) { console.error('[SNAPSS] ✗ rdv-cron non démarré:', e.message); }

console.log('[MVP2] Routes chargées — ' + new Date().toISOString());
try { require('./src/modules/snapss/assistant'); console.log('[SNAPSS] ✓ assistant chargé'); }
catch (e) { console.error('[SNAPSS] ✗ MANQUANT:', e.message); }
const Sentry = require("@sentry/node");
Sentry.setupExpressErrorHandler(app);

app.listen(PORT, '0.0.0.0', () => {
  const env = process.env.NODE_ENV || 'development';
  console.log(`[TOIT] Serveur MVP2 démarré — port ${PORT} — env ${env} — ${new Date().toISOString()}`);
  console.log(`[TOIT] Dashboard → http://localhost:${PORT}/dashboard-frontend.html`);
  if (process.env.AUTH_DISABLED === 'true' || process.env.AUTH_DISABLED === '1') console.warn('[SÉCURITÉ] ⚠️  AUTH_DISABLED=true — NE PAS utiliser en production');
  if (!process.env.JWT_SECRET) console.warn('[SÉCURITÉ] ⚠️  JWT_SECRET absent — auth désactivée');
  if (!process.env.GROQ_API_KEY) console.warn('[CONFIG] ⚠️  GROQ_API_KEY absent — transcription désactivée');
});
// force redeploy