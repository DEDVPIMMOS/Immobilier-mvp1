/**
 * scripts/immos-agent-reporter.js
 * Extrait de immos-agent.js — construction/écriture de rapport,
 * notification WhatsApp enrichie (fichier:ligne + PR GitHub + tests X/Y),
 * et rapport d'erreur Railway quand /api/health ne répond pas 200 après push.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const REPORTS_DIR = path.join(ROOT, 'reports');

function ensureReportsDir() {
  if (!fs.existsSync(REPORTS_DIR)) fs.mkdirSync(REPORTS_DIR, { recursive: true });
}

function formatTestResult(testResult) {
  if (!testResult) return '_non exécuté_';
  const base = testResult.passed + '/' + testResult.total + ' passed';
  const extras = [];
  if (testResult.failed) extras.push(testResult.failed + ' failed');
  if (testResult.skipped) extras.push(testResult.skipped + ' skipped');
  return extras.length ? base + ' (' + extras.join(', ') + ')' : base;
}

/**
 * Construit le Markdown du rapport d'exécution.
 */
function buildReport({
  timestamp, bugs, applied, refused, commented, suggestions,
  branch, railwayStatus, prUrl, testResult,
}) {
  const sections = [
    '# Rapport ImmOS auto-debug — ' + timestamp,
    '',
    '## Bugs détectés (' + bugs.length + ')',
    bugs.length === 0
      ? '_Aucun bug runtime détecté dans `/api/health/errors`._'
      : bugs.map(b => '- **' + (b.module || '?') + '** : ' + (b.message || '')
          + (b.line ? '\n  - `' + b.line + '`' : '')).join('\n'),
    '',
    '## Fixes appliqués (' + applied.length + ')',
    applied.length === 0
      ? '_Aucun fix appliqué._'
      : applied.map(a => '- `' + a.file + (a.line ? ':' + a.line : '') + '`'
          + ' — confidence=' + a.confidence
          + '\n  - ' + (a.explanation || '')).join('\n'),
    '',
    '## PRs existantes commentées (' + (commented?.length || 0) + ')',
    !commented || commented.length === 0
      ? '_Aucune PR existante trouvée pour les fichiers concernés._'
      : commented.map(c => '- `' + c.file + (c.line ? ':' + c.line : '') + '` → PR #'
          + c.prNumber + ' (' + c.prUrl + ')').join('\n'),
    '',
    '## Fixes refusés (' + refused.length + ')',
    refused.length === 0
      ? '_Aucun fix refusé._'
      : refused.map(r => '- **' + r.reason + '** — ' + (r.error?.message || '')
          + (typeof r.confidence === 'number' ? ' (confidence=' + r.confidence + ')' : '')
          + (r.explanation ? '\n  - ' + r.explanation : '')
          + (r.output ? '\n  - ```\n' + r.output + '\n```' : '')).join('\n'),
    '',
    '## Tests',
    formatTestResult(testResult),
    '',
    '## Railway /api/health',
    railwayStatus
      ? (railwayStatus.ok ? '✅ 200 OK' : '❌ status=' + railwayStatus.status
          + (railwayStatus.error ? ' — ' + railwayStatus.error : ''))
      : '_Non vérifié (aucun push effectué)._',
    '',
    '## Actions suggérées pour Arthur/Joachim',
    suggestions.length === 0
      ? '_Aucune action particulière nécessaire._'
      : suggestions.map(s => '- ' + s).join('\n'),
    '',
    branch ? '## Branche créée\n`' + branch + '`' : '',
    prUrl ? '## Pull Request\n' + prUrl : '',
  ].filter(Boolean);
  return sections.join('\n');
}

/**
 * Rapport d'erreur Railway dédié (ne remplace pas le rapport principal).
 * Écrit quand /api/health ne répond pas 200 après un push.
 */
function buildRailwayErrorReport({ timestamp, branch, railwayStatus, applied, appUrl }) {
  return [
    '# Railway health error — ' + timestamp,
    '',
    '⚠️  Après le push de la branche `' + branch + '`, `' + appUrl + '/api/health` a répondu :',
    '',
    '- **status HTTP** : ' + railwayStatus.status,
    railwayStatus.error ? '- **erreur réseau** : ' + railwayStatus.error : '',
    '',
    '## Fichiers modifiés dans ce push',
    applied.map(a => '- `' + a.file + (a.line ? ':' + a.line : '') + '` — ' + (a.explanation || '')).join('\n'),
    '',
    '## Action prise',
    '- La PR N\'A PAS été ouverte.',
    '- La branche locale `' + branch + '` a été supprimée.',
    '- La branche distante `origin/' + branch + '` a été supprimée (push --delete).',
    '- Les commits correspondants ne sont plus accessibles sur le remote.',
    '',
    '## À faire',
    '1. Vérifier les logs Railway pour comprendre pourquoi `/api/health` renvoie ' + railwayStatus.status,
    '2. Ré-appliquer manuellement les fixes si ils sont corrects, via un nouveau commit',
    '3. Ou investiguer si c\'est le patch qui a cassé le déploiement',
  ].filter(Boolean).join('\n');
}

function writeReport(timestamp, content, kind = 'auto-debug') {
  ensureReportsDir();
  const file = path.join(REPORTS_DIR, kind + '-' + timestamp + '.md');
  fs.writeFileSync(file, content, 'utf8');
  console.log('[agent] 📝 rapport :', file);
  return file;
}

/**
 * Construit le corps du message WhatsApp envoyé au numéro AGENT_PHONE.
 * Format compact, inclut filename:line, lien PR et tests X/Y.
 */
function buildWhatsAppMessage({
  timestamp, applied, refused, commented, testResult,
  prUrl, railwayStatus, branch,
}) {
  const shortTs = timestamp.split('T')[0];
  const lines = [
    '[IMMOS AUTO-DEBUG] ' + shortTs,
    '✓ ' + applied.length + ' fix(es) appliqué(s) | ✗ ' + refused.length
      + ' refusé(s) | 💬 ' + (commented?.length || 0) + ' PR(s) commentée(s)',
    '',
  ];

  if (applied.length > 0) {
    lines.push('Fichiers corrigés :');
    for (const a of applied.slice(0, 5)) {
      const loc = a.file + (a.line ? ':' + a.line : '');
      const exp = (a.explanation || '').slice(0, 80);
      const tag = a.fixProvider === 'claude'
        ? ' 🤖' + (a.claudeTokens ? ' (' + a.claudeTokens + ' tok)' : '')
        : ' ⚡';
      lines.push('• ' + loc + ' — ' + exp + tag);
    }
    lines.push('');
    const claudeCount = applied.filter(a => a.fixProvider === 'claude').length;
    if (claudeCount === applied.length) {
      const totalTok = applied.reduce((s, a) => s + (a.claudeTokens || 0), 0);
      lines.push('🤖 Fix généré par : Claude API' + (totalTok ? ' (' + totalTok + ' tokens)' : ''));
    } else if (claudeCount > 0) {
      lines.push('🤖 ' + claudeCount + '× Claude / ⚡ ' + (applied.length - claudeCount) + '× Groq');
    } else {
      lines.push('⚡ Fix généré par : Groq (fallback)');
    }
    lines.push('');
  }

  if (commented && commented.length > 0) {
    lines.push('PRs existantes commentées :');
    for (const c of commented.slice(0, 3)) {
      const loc = c.file + (c.line ? ':' + c.line : '');
      lines.push('• ' + loc + ' → PR #' + c.prNumber);
    }
    lines.push('');
  }

  if (prUrl) {
    lines.push('PR : ' + prUrl);
  } else if (branch) {
    lines.push('Branche : ' + branch + ' (PR non ouverte)');
  }

  lines.push('Tests : ' + formatTestResult(testResult));

  if (railwayStatus) {
    lines.push('Railway /api/health : '
      + (railwayStatus.ok ? '200 ✓' : '❌ ' + railwayStatus.status));
  }

  return lines.join('\n');
}

/**
 * Construit la section "Santé métier" pour le message WhatsApp.
 * Liste les résultats des scénarios DB (8-10) séparément des erreurs de code.
 */
function buildMetierHealthSection(metierResults) {
  if (!metierResults || metierResults.length === 0) return '';
  const [doublons, cr, tokens] = metierResults;
  const fmt = r => (!r || r.status === 'passed') ? '✅' : `⚠️ ${r.actual}`;
  return [
    '📊 Santé métier :',
    '- Doublons : ' + fmt(doublons),
    '- CR manquants : ' + fmt(cr),
    '- Tokens expirés : ' + fmt(tokens),
  ].join('\n');
}

/**
 * Envoie le message WhatsApp via l'API Meta Graph directement.
 * Accepte soit un `messageBody` explicite, soit un `reportText` fallback.
 * Variables manquantes → no-op silencieux.
 */
async function notifyWhatsApp({ agentPhone, messageBody, reportText }) {
  const token   = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const to      = agentPhone || process.env.AGENT_PHONE;

  if (!token || !phoneId || !to) {
    console.log('[agent] ℹ️  variables WhatsApp manquantes — notification ignorée');
    return { ok: false, reason: 'missing_vars' };
  }

  const body = (messageBody || ('[IMMOS AUTO-DEBUG]\n' + (reportText || ''))).slice(0, 1500);

  try {
    const res = await fetch(
      `https://graph.facebook.com/v21.0/${phoneId}/messages`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to,
          type: 'text',
          text: { body },
        }),
        signal: AbortSignal.timeout(10000),
      },
    );
    const json = await res.json();
    if (!res.ok) {
      console.error('[agent] ✗ WhatsApp API error :', JSON.stringify(json));
      return { ok: false, status: res.status, error: json };
    }
    console.log('[agent] ✅ WhatsApp envoyé à', to);
    return { ok: true, status: res.status };
  } catch (err) {
    console.log('[agent] ✗ notification WhatsApp échouée :', err.message);
    return { ok: false, error: err.message };
  }
}

module.exports = {
  ensureReportsDir,
  buildReport,
  buildRailwayErrorReport,
  buildWhatsAppMessage,
  buildMetierHealthSection,
  writeReport,
  notifyWhatsApp,
  formatTestResult,
  REPORTS_DIR,
};
