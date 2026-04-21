#!/usr/bin/env node
/**
 * scripts/immos-agent.js
 * ImmOS auto-debug agent — boucle autonome.
 *
 * Pipeline :
 *   1. DÉTECTION : GET /api/health/errors
 *   2. ANALYSE   : extrait le fichier + ligne depuis le stack trace
 *   3. FIX       : appelle Groq (llama-3.3-70b-versatile) avec prompt strict JSON
 *   4. DEDUP PR  : si une PR open touche déjà le fichier → commente et skip
 *   5. APPLICATION : si confidence > 0.85 ET needs_review=false → écrit le patch
 *   6. VALIDATION  : npm test → si vert → commit + push fix/auto-TIMESTAMP
 *   7. HEALTH      : GET $APP_URL/api/health → si !=200 → rollback branche + rapport
 *   8. PR          : ouvre la PR via GitHub API (dedup géré à l'étape 4)
 *   9. RAPPORT     : reports/auto-debug-TIMESTAMP.md
 *  10. WHATSAPP    : notification avec fichier:ligne, lien PR, tests X/Y
 *
 * Garde-fous (needs_review=true forcé) :
 *   - Fichiers : src/modules/whatsapp/flows.js, src/modules/pipeline/upload.js, server.js
 *   - Répertoires : src/modules/relance/, src/modules/scoring/, src/modules/pipeline/
 *   - Tout fichier > 400 lignes
 *   - Jamais de touche aux variables d'environnement
 *   - Rollback auto (git checkout --) si tests KO après patch
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const reporter = require('./immos-agent-reporter');
const gh = require('./immos-agent-github');
const groq = require('./immos-agent-groq');
const { runE2ETests } = require('./immos-agent-e2e');

// ─── Config ─────────────────────────────────────────────────────────
const ROOT = path.resolve(__dirname, '..');
const APP_URL = process.env.APP_URL || 'http://localhost:3000';
const AGENT_PHONE = process.env.AGENT_PHONE || '';
const BASE_BRANCH = process.env.BASE_BRANCH || 'mvp2';
const CONFIDENCE_THRESHOLD = 0.85;
const MAX_BUGS_PER_RUN = 5;
const MAX_FILE_LINES = groq.MAX_FILE_LINES;

// ─── Utilitaires ────────────────────────────────────────────────────
function log(...args) { console.log('[agent]', ...args); }

// ─── Runtime checks (avant analyse statique) ────────────────────────
async function runRuntimeChecks() {
  const results = [];

  async function probe(label, path, method, fetchOpts, validate) {
    const url = APP_URL + path;
    try {
      const res = await fetch(url, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(10000),
        ...fetchOpts,
      });
      const result = await validate(res);
      results.push({ label, path, ...result });
    } catch (err) {
      results.push({ label, path, ok: false, status: 'ERR', expected: err.message });
    }
  }

  // 1. GET / → 302
  await probe('GET /', '/', 'GET', {}, async (res) => ({
    ok: res.status === 302,
    status: res.status,
    expected: '302',
  }));

  // 2. GET /api/mvp2/dossier/.../timeline → 200 + { events: [...] } ≥1
  await probe(
    'GET /api/mvp2/dossier/.../timeline',
    '/api/mvp2/dossier/d880626b-c1fc-47dc-8fda-70f1fc1b935e/timeline',
    'GET', {},
    async (res) => {
      if (res.status !== 200) return { ok: false, status: res.status, expected: '200 + events≥1' };
      try {
        const data = await res.json();
        const ok = Array.isArray(data.events) && data.events.length >= 1;
        return { ok, status: ok ? res.status : res.status + '/events=0', expected: '200 + events≥1' };
      } catch {
        return { ok: false, status: res.status + '/json-invalid', expected: '200 + events≥1' };
      }
    },
  );

  // 3. GET /dashboard-frontend.html → 200
  await probe('GET /dashboard-frontend.html', '/dashboard-frontend.html', 'GET', {}, async (res) => ({
    ok: res.status === 200,
    status: res.status,
    expected: '200',
  }));

  // 4. GET /landing → 200
  await probe('GET /landing', '/landing', 'GET', {}, async (res) => ({
    ok: res.status === 200,
    status: res.status,
    expected: '200',
  }));

  // 5. POST /api/mvp2/whatsapp/webhook → 200 ou 403 (jamais 500)
  await probe(
    'POST /api/mvp2/whatsapp/webhook',
    '/api/mvp2/whatsapp/webhook',
    'POST',
    { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) },
    async (res) => ({
      ok: res.status === 200 || res.status === 403,
      status: res.status,
      expected: '200 or 403',
    }),
  );

  const failed = results.filter(r => !r.ok);
  for (const r of failed) {
    console.log(`[AUTO-DEBUG] ✗ RUNTIME ${r.path} ${r.status}`);
  }
  if (failed.length === 0) {
    console.log('[AUTO-DEBUG] ✓ RUNTIME all OK');
  }

  return results;
}

async function fetchErrors() {
  try {
    const res = await fetch(APP_URL + '/api/health/errors', {
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch (err) {
    log('⚠️  impossible de lire /api/health/errors :', err.message);
    return [];
  }
}

function applyPatch(analysis) {
  const { result, abs, file } = analysis;
  if (!result || !result.patch || typeof result.patch !== 'string') return false;
  if (result.patch.split('\n').length > MAX_FILE_LINES) {
    log('✗ patch refusé (>400 lignes) :', file);
    return false;
  }
  fs.writeFileSync(abs, result.patch, 'utf8');
  log('✓ patch appliqué :', file);
  return true;
}

function runGit(args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout || '') + (r.stderr || '') };
}

function runTests() {
  const r = spawnSync('npm', ['test'], { cwd: ROOT, encoding: 'utf8' });
  return { ok: r.status === 0, output: (r.stdout || '') + (r.stderr || '') };
}

function rollbackFile(relPath) { runGit(['checkout', '--', relPath]); }

function commitAndPush(branch, message, files) {
  const checkout = runGit(['checkout', '-b', branch]);
  if (!checkout.ok) return { ok: false, stage: 'checkout', out: checkout.out };
  for (const f of files) {
    const add = runGit(['add', f]);
    if (!add.ok) return { ok: false, stage: 'add', out: add.out };
  }
  const commit = runGit(['commit', '-m', message]);
  if (!commit.ok) return { ok: false, stage: 'commit', out: commit.out };
  const push = runGit(['push', '-u', 'origin', branch]);
  if (!push.ok) return { ok: false, stage: 'push', out: push.out };
  return { ok: true };
}

/**
 * Supprime la branche locale + remote après échec Railway health.
 */
function deleteBranch(branch) {
  runGit(['push', 'origin', '--delete', branch]);
  runGit(['checkout', BASE_BRANCH]);
  runGit(['branch', '-D', branch]);
}

// ─── Pipeline principal ─────────────────────────────────────────────
async function main() {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  log('🤖 démarrage —', timestamp);
  reporter.ensureReportsDir();

  const bugs = [];
  const applied = [];
  const refused = [];
  const commented = [];
  const suggestions = [];
  let testResult = null;
  let railwayStatus = null;
  let prUrl = null;
  let branch = null;

  // 0. RUNTIME CHECKS
  const runtimeChecks = await runRuntimeChecks();
  const runtimeFailed = runtimeChecks.filter(r => !r.ok);
  if (runtimeFailed.length > 0) {
    suggestions.push(
      '## Runtime checks — ' + runtimeFailed.length + ' échec(s)\n\n'
      + runtimeFailed
          .map(r => `- **${r.label}** : attendu=\`${r.expected}\` / obtenu=\`${r.status}\``)
          .join('\n'),
    );
  }

  // 1. DÉTECTION
  const errors = await fetchErrors();
  log('erreurs détectées :', errors.length);

  if (errors.length === 0) {
    log('ℹ️  aucune erreur runtime — scan des tests Vitest');
    const tr = runTests();
    testResult = gh.parseVitestSummary(tr.output);
    suggestions.push(tr.ok
      ? 'Tests Vitest OK et aucune erreur runtime — rien à corriger.'
      : 'Tests Vitest en échec — cf. sortie ci-dessous :\n\n```\n' + tr.output.slice(-2000) + '\n```');
  }

  // 2 + 3 + 4 + 5 + 6. ANALYSE → DEDUP → FIX → VALIDATION
  for (const err of errors.slice(0, MAX_BUGS_PER_RUN)) {
    bugs.push(err);
    const analysis = await groq.analyzeError(err);
    if (analysis.skipped) {
      refused.push({ error: err, reason: analysis.skipped });
      continue;
    }
    const r = analysis.result;
    if (!r || typeof r.confidence !== 'number') {
      refused.push({ error: err, reason: 'invalid_groq_response' });
      continue;
    }
    if (r.confidence < CONFIDENCE_THRESHOLD || r.needs_review) {
      refused.push({
        error: err,
        reason: r.needs_review ? 'needs_review' : 'low_confidence',
        confidence: r.confidence,
        explanation: r.explanation,
      });
      continue;
    }

    // 4. DEDUP : PR déjà ouverte sur ce fichier → commente, skip
    const existingPR = await gh.findOpenPRForFile(analysis.file);
    if (existingPR) {
      const commentBody = [
        '🤖 **ImmOS auto-debug agent**',
        '',
        'Nouvelle erreur détectée sur `' + analysis.file + ':' + analysis.line + '` :',
        '> ' + (err.message || '').replace(/\n/g, ' '),
        '',
        '**Fix proposé** (confidence=' + r.confidence + ') :',
        r.explanation || '_(pas d\'explication)_',
        '',
        '_Pas de nouvelle PR ouverte — cette PR couvre déjà ce fichier._',
      ].join('\n');
      const ok = await gh.commentOnPR(existingPR.number, commentBody);
      commented.push({
        file: analysis.file,
        line: analysis.line,
        error: err,
        prNumber: existingPR.number,
        prUrl: existingPR.html_url,
        commentOk: ok,
      });
      continue;
    }

    // 5. APPLICATION
    const ok = applyPatch(analysis);
    if (!ok) {
      refused.push({ error: err, reason: 'patch_invalid_or_too_large' });
      continue;
    }

    // 6. VALIDATION
    const tr = runTests();
    testResult = gh.parseVitestSummary(tr.output) || testResult;
    if (!tr.ok) {
      log('✗ tests en échec après patch — rollback');
      rollbackFile(analysis.file);
      refused.push({
        error: err,
        reason: 'tests_failed_after_patch',
        output: tr.output.slice(-1500),
      });
      continue;
    }

    applied.push({
      error: err,
      file: analysis.file,
      line: analysis.line,
      explanation: r.explanation,
      confidence: r.confidence,
      fixProvider: analysis.fixProvider || 'groq',
      claudeTokens: analysis.claudeTokens || 0,
    });
  }

  // 7. Commit + push + health Railway + PR
  if (applied.length > 0) {
    branch = 'fix/auto-' + timestamp;
    const msg = 'fix(auto): ' + applied.length + ' auto-patch(es) par ImmOS agent\n\n'
      + applied.map(a => '- ' + a.file + ':' + a.line + ' : ' + (a.explanation || '')).join('\n');
    const files = applied.map(a => a.file);
    const gitRes = commitAndPush(branch, msg, files);
    if (!gitRes.ok) {
      suggestions.push('Commit/push échoué (étape ' + gitRes.stage + ') — branche '
        + branch + ' à pousser manuellement.\n```\n' + gitRes.out.slice(-800) + '\n```');
    } else {
      // 7b. Health-check Railway après push
      log('🩺 check Railway health…');
      railwayStatus = await gh.checkRailwayHealth(APP_URL);
      if (!railwayStatus.ok) {
        log('❌ Railway unhealthy (status=' + railwayStatus.status + ') — rollback branche + rapport');
        const railwayReport = reporter.buildRailwayErrorReport({
          timestamp, branch, railwayStatus, applied, appUrl: APP_URL,
        });
        reporter.writeReport(timestamp, railwayReport, 'railway-error');
        suggestions.push('⚠️  Railway `/api/health` = ' + railwayStatus.status
          + ' après push — branche `' + branch + '` supprimée, PR non ouverte. '
          + 'Voir `reports/railway-error-' + timestamp + '.md`.');
        deleteBranch(branch);
        branch = null;
      } else {
        // 8. Ouverture PR via GitHub API
        const prBody = gh.buildPRBody({ applied, testResult, timestamp });
        const prData = await gh.openPR({
          branch,
          title: 'fix(auto): ImmOS auto-debug agent — ' + timestamp,
          body: prBody,
          base: BASE_BRANCH,
        });
        if (prData) prUrl = prData.html_url;
        else suggestions.push('PR non ouverte via GitHub API — fallback sur le workflow `gh pr create`.');
      }
    }
  }

  // E2E — skippé en CI
  let e2eResults = null;
  if (process.env.GITHUB_ACTIONS !== 'true') {
    e2eResults = await runE2ETests();
    log(e2eResults.summary);
    if (e2eResults.failed > 0 && applied.length === 0) {
      const e2eReport = [
        '# E2E failures — ' + timestamp,
        '',
        e2eResults.results
          .filter(r => r.status === 'failed')
          .map(r => `- **${r.name}** : attendu=${r.expected} / obtenu=${r.actual} (${r.durationMs}ms)`)
          .join('\n'),
      ].join('\n');
      reporter.writeReport(timestamp, e2eReport, 'e2e-fail');
    }
  } else {
    log('E2E : skipped (CI env)');
  }

  // 9. RAPPORT principal
  const reportText = reporter.buildReport({
    timestamp, bugs, applied, refused, commented, suggestions,
    branch, railwayStatus, prUrl, testResult,
  });
  const reportFile = reporter.writeReport(timestamp, reportText);

  // 10. NOTIFICATION WhatsApp
  // Cas spécial : run cron (GITHUB_EVENT_NAME=schedule) sans aucun bug détecté
  // → ping RAS quotidien pour confirmer que le cron tourne et que la prod est OK.
  const isCronRun = process.env.GITHUB_EVENT_NAME === 'schedule';
  const e2eSuffix = e2eResults
    ? (e2eResults.failed === 0
        ? ` — ${e2eResults.summary}`
        : ` — ⚠️ ${e2eResults.failed} E2E échoué(s) — vérifier prod WhatsApp`)
    : '';
  let messageBody;
  if (isCronRun && bugs.length === 0) {
    const now = new Date();
    const date = now.toISOString().slice(0, 10);
    const time = now.toISOString().slice(11, 16) + ' UTC';
    const testStr = testResult ? testResult.passed + '/' + testResult.total : '?/?';
    messageBody = '✅ ImmOS RAS — ' + date + ' ' + time + ' — prod OK — Tests ' + testStr + e2eSuffix;
  } else {
    messageBody = reporter.buildWhatsAppMessage({
      timestamp, applied, refused, commented, testResult,
      prUrl, railwayStatus, branch,
    }) + e2eSuffix;
  }
  await reporter.notifyWhatsApp({
    appUrl: APP_URL, agentPhone: AGENT_PHONE, messageBody, reportText,
  });

  log('✅ terminé — rapport :', reportFile);
  return {
    reportFile,
    applied: applied.length,
    refused: refused.length,
    commented: commented.length,
    bugs: bugs.length,
    branch,
    prUrl,
    railwayStatus,
  };
}

if (require.main === module) {
  main().catch(err => {
    console.error('[agent] 💥 crash :', err);
    process.exit(1);
  });
}

module.exports = {
  main,
  // Re-exports utiles pour smoke-tests / debug
  extractFileLocation: groq.extractFileLocation,
  isBlocked: groq.isBlocked,
  BLOCKED_PATHS: groq.BLOCKED_PATHS,
  CONFIDENCE_THRESHOLD,
  MAX_FILE_LINES,
};
