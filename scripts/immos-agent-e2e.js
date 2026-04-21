'use strict';
/**
 * scripts/immos-agent-e2e.js
 * Tests E2E WhatsApp — 4 scénarios de vérification prod.
 * Appelé par immos-agent.js (skippé en CI).
 */

const path = require('path');

// ─── Helpers ────────────────────────────────────────────────────────
async function fetchWithTimeout(url, opts, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function sendWhatsAppMessage(text) {
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const token   = process.env.WHATSAPP_ACCESS_TOKEN;
  const to      = process.env.AGENT_PHONE;
  const res = await fetchWithTimeout(
    `https://graph.facebook.com/v21.0/${phoneId}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { body: text },
      }),
    },
    10000,
  );
  return res;
}

// ─── Scénarios ──────────────────────────────────────────────────────
async function scenarioHealth(appUrl) {
  const t0 = Date.now();
  try {
    const res = await fetchWithTimeout(appUrl + '/api/health', {}, 5000);
    return {
      name: 'Santé app',
      status: res.status === 200 ? 'passed' : 'failed',
      expected: 'HTTP 200',
      actual: 'HTTP ' + res.status,
      durationMs: Date.now() - t0,
    };
  } catch (err) {
    return {
      name: 'Santé app',
      status: 'failed',
      expected: 'HTTP 200',
      actual: err.message,
      durationMs: Date.now() - t0,
    };
  }
}

async function scenarioTextMessage(appUrl) {
  const t0 = Date.now();
  try {
    await sendWhatsAppMessage('Bonjour, test automatique ImmOS');
    // Attendre 20s puis vérifier l'absence d'erreurs récentes
    await new Promise(r => setTimeout(r, 20000));
    const res = await fetchWithTimeout(appUrl + '/api/health/errors', {}, 5000);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const errors = await res.json();
    const cutoff = Date.now() - 30000;
    const recent = Array.isArray(errors)
      ? errors.filter(e => e.timestamp && new Date(e.timestamp).getTime() > cutoff)
      : [];
    return {
      name: 'Message texte reçu',
      status: recent.length === 0 ? 'passed' : 'failed',
      expected: 'Aucune erreur dans les 30 dernières secondes',
      actual: recent.length === 0 ? 'OK' : `${recent.length} erreur(s) récente(s)`,
      durationMs: Date.now() - t0,
    };
  } catch (err) {
    return {
      name: 'Message texte reçu',
      status: 'failed',
      expected: 'Aucune erreur dans les 30 dernières secondes',
      actual: err.message,
      durationMs: Date.now() - t0,
    };
  }
}

async function scenarioWebhook(appUrl) {
  const t0 = Date.now();
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{
      changes: [{
        value: {
          messages: [{
            from: process.env.AGENT_PHONE,
            type: 'text',
            text: { body: 'e2e-webhook-test' },
            timestamp: Math.floor(Date.now() / 1000).toString(),
            id: 'e2e-test-' + Date.now(),
          }],
          metadata: {
            phone_number_id: process.env.WHATSAPP_PHONE_NUMBER_ID,
          },
        },
      }],
    }],
  };
  try {
    const res = await fetchWithTimeout(
      appUrl + '/webhook/whatsapp',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      10000,
    );
    return {
      name: 'Webhook actif',
      status: res.status === 200 ? 'passed' : 'failed',
      expected: 'HTTP 200',
      actual: 'HTTP ' + res.status,
      durationMs: Date.now() - t0,
    };
  } catch (err) {
    return {
      name: 'Webhook actif',
      status: 'failed',
      expected: 'HTTP 200',
      actual: err.message,
      durationMs: Date.now() - t0,
    };
  }
}

async function scenarioSupabase() {
  const t0 = Date.now();
  try {
    const { supabase } = require('../src/shared/supabase');
    const { count, error } = await supabase
      .from('acquereurs')
      .select('*', { count: 'exact', head: true });
    if (error) throw new Error(error.message);
    return {
      name: 'Supabase accessible',
      status: 'passed',
      expected: 'count >= 0',
      actual: 'count = ' + (count ?? 0),
      durationMs: Date.now() - t0,
    };
  } catch (err) {
    return {
      name: 'Supabase accessible',
      status: 'failed',
      expected: 'count >= 0',
      actual: err.message,
      durationMs: Date.now() - t0,
    };
  }
}

async function scenarioDashboard(appUrl) {
  const t0 = Date.now();
  const name = 'Dashboard principal';
  try {
    const res = await fetchWithTimeout(appUrl + '/dashboard.html', {}, 5000);
    return { name, status: res.status === 200 ? 'passed' : 'failed',
      expected: 'HTTP 200', actual: 'HTTP ' + res.status, durationMs: Date.now() - t0 };
  } catch (err) {
    return { name, status: 'failed', expected: 'HTTP 200', actual: err.message, durationMs: Date.now() - t0 };
  }
}

async function scenarioDashboardFrontend(appUrl) {
  const t0 = Date.now();
  const name = 'Dashboard frontend';
  try {
    const res = await fetchWithTimeout(appUrl + '/dashboard-frontend.html', {}, 5000);
    return { name, status: res.status === 200 ? 'passed' : 'failed',
      expected: 'HTTP 200', actual: 'HTTP ' + res.status, durationMs: Date.now() - t0 };
  } catch (err) {
    return { name, status: 'failed', expected: 'HTTP 200', actual: err.message, durationMs: Date.now() - t0 };
  }
}

async function scenarioApiStats(appUrl) {
  const t0 = Date.now();
  const name = 'API stats';
  try {
    const res = await fetchWithTimeout(appUrl + '/api/mvp2/metrics', {}, 5000);
    if (res.status !== 200) {
      return { name, status: 'failed', expected: 'HTTP 200 + JSON',
        actual: 'HTTP ' + res.status, durationMs: Date.now() - t0 };
    }
    try { await res.json(); } catch {
      return { name, status: 'failed', expected: 'HTTP 200 + JSON',
        actual: 'HTTP 200 + body non-JSON', durationMs: Date.now() - t0 };
    }
    return { name, status: 'passed', expected: 'HTTP 200 + JSON',
      actual: 'JSON valide', durationMs: Date.now() - t0 };
  } catch (err) {
    return { name, status: 'failed', expected: 'HTTP 200 + JSON',
      actual: err.message, durationMs: Date.now() - t0 };
  }
}

async function scenarioDoublonsAcquereurs() {
  const t0 = Date.now();
  const name = 'Doublons acquéreurs';
  try {
    const { supabase } = require('../src/shared/supabase');
    const { data, error } = await supabase.from('acquereurs').select('phone');
    if (error) throw new Error(error.message);
    const counts = {};
    for (const row of (data || [])) {
      if (row.phone) counts[row.phone] = (counts[row.phone] || 0) + 1;
    }
    const n = Object.values(counts).filter(c => c > 1).length;
    return {
      name, isMetier: true,
      status: n === 0 ? 'passed' : 'failed',
      expected: 'Aucun doublon', actual: n === 0 ? 'OK' : `${n} phones en double`,
      metierMessage: n > 0 ? `⚠️ Doublons acquéreurs détectés : ${n} phones en double` : null,
      durationMs: Date.now() - t0,
    };
  } catch (err) {
    return { name, isMetier: true, status: 'failed', expected: 'Aucun doublon',
      actual: err.message, metierMessage: null, durationMs: Date.now() - t0 };
  }
}

async function scenarioCRNonSauvegardes() {
  const t0 = Date.now();
  const name = 'CR non sauvegardés';
  try {
    const { supabase } = require('../src/shared/supabase');
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { count, error } = await supabase
      .from('dossiers_ab')
      .select('*', { count: 'exact', head: true })
      .is('cr_vendeur', null)
      .gte('created_at', since);
    if (error) throw new Error(error.message);
    const cnt = count ?? 0;
    return {
      name, isMetier: true,
      status: cnt === 0 ? 'passed' : 'failed',
      expected: '0 dossier sans CR', actual: cnt === 0 ? 'OK' : `${cnt} dossiers`,
      metierMessage: cnt > 0 ? `⚠️ ${cnt} dossiers créés aujourd'hui sans CR sauvegardé` : null,
      durationMs: Date.now() - t0,
    };
  } catch (err) {
    return { name, isMetier: true, status: 'failed', expected: '0 dossier sans CR',
      actual: err.message, metierMessage: null, durationMs: Date.now() - t0 };
  }
}

async function scenarioTokensExpires() {
  const t0 = Date.now();
  const name = 'Tokens upload expirés';
  try {
    const { supabase } = require('../src/shared/supabase');
    const now = new Date().toISOString();
    const { count, error } = await supabase
      .from('upload_tokens')
      .select('*', { count: 'exact', head: true })
      .lt('expires_at', now)
      .eq('used', false);
    if (error) throw new Error(error.message);
    const cnt = count ?? 0;
    return {
      name, isMetier: true,
      status: cnt <= 10 ? 'passed' : 'failed',
      expected: '<= 10 tokens expirés', actual: cnt === 0 ? 'OK' : `${cnt} tokens`,
      metierMessage: cnt > 10 ? `⚠️ ${cnt} tokens upload expirés non utilisés` : null,
      durationMs: Date.now() - t0,
    };
  } catch (err) {
    return { name, isMetier: true, status: 'failed', expected: '<= 10 tokens',
      actual: err.message, metierMessage: null, durationMs: Date.now() - t0 };
  }
}

// Scénario 11 — Simulation agent immobilier complet
// Envoie un payload WhatsApp webhook comme si un vrai agent écrivait,
// puis vérifie qu'un nouveau job Supabase est créé dans les 30s.
async function scenarioAgentComplet(appUrl) {
  const t0 = Date.now();
  const name = 'Simulation agent complet';
  const testId = 'e2e-agent-' + Date.now();
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{
      changes: [{
        value: {
          messages: [{
            from: process.env.AGENT_PHONE,
            type: 'text',
            text: { body: 'visite 12 rue de Rivoli 75001' },
            timestamp: Math.floor(Date.now() / 1000).toString(),
            id: testId,
          }],
          metadata: { phone_number_id: process.env.WHATSAPP_PHONE_NUMBER_ID },
        },
      }],
    }],
  };

  try {
    const res = await fetchWithTimeout(
      appUrl + '/webhook/whatsapp',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
      10000,
    );
    if (res.status !== 200) {
      return { name, status: 'failed', expected: 'HTTP 200 + job créé',
        actual: 'HTTP ' + res.status, durationMs: Date.now() - t0 };
    }

    // Vérifier qu'un nouveau job est apparu dans les 30s
    const { supabase } = require('../src/shared/supabase');
    const sinceIso = new Date(Date.now() - 60000).toISOString();
    const deadline = Date.now() + 30000;
    let jobFound = false;
    while (Date.now() < deadline) {
      const { count, error } = await supabase
        .from('jobs')
        .select('*', { count: 'exact', head: true })
        .gte('created_at', sinceIso);
      if (!error && (count ?? 0) > 0) { jobFound = true; break; }
      await new Promise(r => setTimeout(r, 3000));
    }

    return {
      name,
      status: jobFound ? 'passed' : 'failed',
      expected: 'HTTP 200 + job créé dans les 30s',
      actual: jobFound ? 'webhook 200 + job Supabase détecté' : 'webhook 200 mais aucun job créé',
      durationMs: Date.now() - t0,
    };
  } catch (err) {
    return { name, status: 'failed', expected: 'HTTP 200 + job créé',
      actual: err.message, durationMs: Date.now() - t0 };
  }
}

// ─── Entrée principale ───────────────────────────────────────────────
async function runE2ETests() {
  const required = ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'AGENT_PHONE', 'APP_URL'];
  const missing  = required.filter(k => !process.env[k]);
  if (missing.length > 0) {
    return {
      passed: 0, failed: 0, results: [], metierResults: [],
      summary: 'E2E skipped — variables manquantes : ' + missing.join(', '),
    };
  }

  const appUrl = process.env.APP_URL;
  const results = [];

  // Scénario 1 — santé app (bloquant si échec)
  const health = await scenarioHealth(appUrl);
  results.push(health);
  if (health.status === 'failed') {
    return {
      passed: 0, failed: 1, results, metierResults: [],
      summary: '❌ E2E arrêté — app inaccessible : ' + health.actual,
    };
  }

  // Scénarios 2-7 en parallèle (HTTP + Supabase check)
  const [msg, webhook, db, dash, dashFe, stats] = await Promise.all([
    scenarioTextMessage(appUrl),
    scenarioWebhook(appUrl),
    scenarioSupabase(),
    scenarioDashboard(appUrl),
    scenarioDashboardFrontend(appUrl),
    scenarioApiStats(appUrl),
  ]);
  results.push(msg, webhook, db, dash, dashFe, stats);

  // Scénario 11 — simulation agent complet (webhook + vérif job Supabase)
  const agentComplet = await scenarioAgentComplet(appUrl);
  results.push(agentComplet);

  // Scénarios 8-10 — cohérence base de données
  const metierResults = await Promise.all([
    scenarioDoublonsAcquereurs(),
    scenarioCRNonSauvegardes(),
    scenarioTokensExpires(),
  ]);

  const passed = results.filter(r => r.status === 'passed').length;
  const failed = results.filter(r => r.status === 'failed').length;

  const { buildMetierHealthSection } = require('./immos-agent-reporter');
  const infraSummary = failed === 0
    ? `✅ E2E : ${passed}/${results.length} scénarios OK`
    : `⚠️ E2E : ${passed}/${results.length} OK — ${failed} échoué(s)`;
  const summary = infraSummary + '\n' + buildMetierHealthSection(metierResults);

  return { passed, failed, results, metierResults, summary };
}

module.exports = { runE2ETests };

// ─── Entry point standalone (cron Railway) ──────────────────────────
// Usage : node scripts/immos-agent-e2e.js
// Exécute les tests + envoie un rapport WhatsApp sur AGENT_PHONE.
async function runStandalone() {
  try { require('dotenv').config(); } catch (_) {}
  const t0 = Date.now();
  console.log('[E2E] Démarrage cron nocturne');
  const result = await runE2ETests();
  const durationS = Math.round((Date.now() - t0) / 1000);

  const allResults = [...(result.results || []), ...(result.metierResults || [])];
  const passed = allResults.filter(r => r.status === 'passed').length;
  const failed = allResults.filter(r => r.status === 'failed').length;
  const failures = allResults.filter(r => r.status === 'failed');

  const dateFr = new Date().toLocaleString('fr-FR', {
    timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  const lines = [
    `🧪 E2E NUIT — ${dateFr}`,
    `✅ ${passed} scénarios OK / ❌ ${failed} échecs`,
  ];
  if (failures.length > 0) {
    lines.push('');
    lines.push('Scénarios en échec :');
    for (const f of failures) lines.push(`- ${f.name} : ${f.actual}`);
  }
  lines.push('');
  lines.push(`Durée totale : ${durationS}s`);
  lines.push(`Prod : ${process.env.APP_URL || 'non configuré'}`);
  const reportText = lines.join('\n');

  console.log('[E2E] Rapport :\n' + reportText);

  // Envoi WhatsApp — best effort
  try {
    const res = await sendWhatsAppMessage(reportText);
    if (!res || !res.ok) {
      const body = res ? await res.text().catch(() => '') : 'no response';
      console.error('[E2E] ✗ Envoi WhatsApp échoué:', body);
    } else {
      console.log('[E2E] ✓ Rapport envoyé sur AGENT_PHONE');
    }
  } catch (err) {
    console.error('[E2E] ✗ Envoi WhatsApp erreur:', err.message);
  }

  process.exit(failed > 0 ? 1 : 0);
}

if (require.main === module) {
  runStandalone().catch(err => {
    console.error('[E2E] ✗ Exécution échouée:', err.message, err.stack);
    process.exit(2);
  });
}
