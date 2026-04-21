/**
 * tests/integration.test.js
 * Tests d'intégration ImmOS : simule un utilisateur réel sur les endpoints critiques.
 *
 * Stratégie :
 * - On construit un mini-app Express en montant directement les routeurs testés,
 *   sans passer par server.js (qui démarre listen/scheduler/intervals).
 * - Les modules externes (Deepgram, WhatsApp, Groq, Supabase) sont mockés via vi.mock
 *   pour garantir l'absence d'appels réseau.
 * - Les routes protégées (/api/mvp2/*) sont montées sans requireAuth : on teste leur
 *   logique métier, pas le middleware d'auth qui a ses propres tests.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';

// ─── Mocks (DOIVENT être déclarés avant tout require) ───────────────
// Empêche le chargement de flows.js → pipeline.js → fluent-ffmpeg
vi.mock('../src/modules/whatsapp/flows.js', () => ({
  handlePostVisitCR: vi.fn(async () => {}),
  handleButtonReply: vi.fn(async () => {}),
  handleTextMessage: vi.fn(async () => {}),
  getSession: vi.fn(async () => ({ state: 'idle' })),
}));

vi.mock('../src/modules/whatsapp/client.js', () => ({
  downloadMedia: vi.fn(async () => Buffer.from('fake-audio-bytes')),
  sendTextMessage: vi.fn(async () => ({ ok: true })),
  sendQuickReplyButtons: vi.fn(async () => ({ ok: true })),
}));

// Supabase : client null pour ce test (pas d'appel DB)
vi.mock('../src/shared/supabase.js', () => ({
  supabase: null,
}));

// ─── Env de test (avant tout chargement de module) ──────────────────
process.env.AUTH_DISABLED = 'true';
process.env.NODE_ENV = 'test';
process.env.WHATSAPP_APP_SECRET = ''; // skip verify signature
process.env.GROQ_API_KEY = process.env.GROQ_API_KEY || 'test-key';

// ─── Construction de l'app de test ──────────────────────────────────
import express from 'express';

function buildTestApp() {
  const app = express();

  // Raw body capture pour /webhook/whatsapp (identique à server.js)
  app.use('/webhook/whatsapp', express.json({
    verify: (req, res, buf) => { req.rawBody = buf; }
  }));
  app.use(express.json());

  // app.locals.supabase = null (comme en mode sans config)
  app.locals.supabase = null;
  app.locals.rateLimit = () => false;

  // Error logger router (GET /api/health/errors)
  const errorLogger = require('../src/shared/error-logger.js');
  app.use(errorLogger.getRouter());

  // Cron health router (GET /api/health, /api/health/crons, etc.)
  app.use(require('../src/modules/cron/health.js'));

  // WhatsApp routes (POST /webhook/whatsapp) — flows/client sont mockés
  app.use(require('../src/modules/whatsapp/routes.js'));

  // Analytics routes (GET /api/mvp2/metrics, POST /api/mvp2/track)
  // Pas de requireAuth en test : on teste les handlers, pas le middleware
  app.use(require('../src/modules/analytics/analytics.js'));

  // Error handler standard
  app.use((err, req, res, next) => {
    console.error('[test] Erreur Express:', err?.message || err);
    if (res.headersSent) return next(err);
    res.status(500).json({ error: 'Erreur interne.' });
  });

  return app;
}

let app;

beforeAll(() => {
  app = buildTestApp();
});

// ─── Tests ──────────────────────────────────────────────────────────
describe('Integration — endpoints critiques ImmOS', () => {
  describe('GET /api/health', () => {
    it('répond 200 avec un JSON valide', { timeout: 10000 }, async () => {
      const res = await request(app).get('/api/health');
      expect(res.status).toBe(200);
      expect(res.body).toBeTypeOf('object');
      expect(res.body).toHaveProperty('ok');
      expect(typeof res.body.ok).toBe('boolean');
    });
  });

  describe('POST /webhook/whatsapp', () => {
    it('accepte un payload message texte valide sans crasher', { timeout: 10000 }, async () => {
      const payload = {
        object: 'whatsapp_business_account',
        entry: [{
          id: 'test-entry-id',
          changes: [{
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: '12345' },
              messages: [{
                id: 'wamid.test-text-' + Date.now(),
                from: '33600000000',
                type: 'text',
                text: { body: 'Bonjour test' },
                timestamp: String(Math.floor(Date.now() / 1000)),
              }],
            },
            field: 'messages',
          }],
        }],
      };
      const res = await request(app)
        .post('/webhook/whatsapp')
        .set('Content-Type', 'application/json')
        .send(payload);
      expect(res.status).toBe(200);
    });

    it('accepte un payload audio simulé sans crasher', { timeout: 10000 }, async () => {
      const payload = {
        object: 'whatsapp_business_account',
        entry: [{
          id: 'test-entry-id',
          changes: [{
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: '12345' },
              messages: [{
                id: 'wamid.test-audio-' + Date.now(),
                from: '33600000000',
                type: 'audio',
                audio: {
                  id: 'media-test-id',
                  mime_type: 'audio/ogg',
                  sha256: 'fake',
                  voice: true,
                },
                timestamp: String(Math.floor(Date.now() / 1000)),
              }],
            },
            field: 'messages',
          }],
        }],
      };
      const res = await request(app)
        .post('/webhook/whatsapp')
        .set('Content-Type', 'application/json')
        .send(payload);
      expect(res.status).toBe(200);
    });
  });

  describe('GET /api/mvp2/metrics', () => {
    it('répond 200 avec un JSON valide', { timeout: 10000 }, async () => {
      const res = await request(app).get('/api/mvp2/metrics');
      expect(res.status).toBe(200);
      expect(res.body).toBeTypeOf('object');
      expect(res.body).toHaveProperty('week');
      expect(res.body).toHaveProperty('track_events');
      expect(res.body).toHaveProperty('recent_events');
      expect(Array.isArray(res.body.recent_events)).toBe(true);
    });
  });

  describe('GET /api/health/errors', () => {
    it('répond 200 avec une liste JSON', { timeout: 10000 }, async () => {
      const res = await request(app).get('/api/health/errors');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
    });
  });

  describe('GET /api/health/crons', () => {
    it('répond 200 avec un JSON valide', { timeout: 10000 }, async () => {
      const res = await request(app).get('/api/health/crons');
      expect(res.status).toBe(200);
      expect(res.body).toBeTypeOf('object');
    });
  });

  describe('POST /api/mvp2/track', () => {
    it('accepte un body valide sans renvoyer 500', { timeout: 10000 }, async () => {
      const res = await request(app)
        .post('/api/mvp2/track')
        .set('Content-Type', 'application/json')
        .send({ event: 'integration_test', metadata: { source: 'vitest' } });
      expect(res.status).not.toBe(500);
      // La route renvoie 200 + { ok: true } sur body valide
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('ok', true);
    });

    it('refuse un body sans event (400, pas 500)', { timeout: 10000 }, async () => {
      const res = await request(app)
        .post('/api/mvp2/track')
        .set('Content-Type', 'application/json')
        .send({ metadata: { source: 'vitest' } });
      expect(res.status).not.toBe(500);
      expect(res.status).toBe(400);
    });
  });
});
