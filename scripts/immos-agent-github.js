/**
 * scripts/immos-agent-github.js
 * Helpers GitHub (PRs open/comment/create), health-check Railway et
 * parsing du résumé Vitest. Extrait de immos-agent.js pour tenir < 400 lignes.
 *
 * Requiert GITHUB_TOKEN + GITHUB_REPOSITORY (auto-fournis par GitHub Actions).
 * En dev local sans ces variables, les fonctions dégradent proprement en no-op.
 */

'use strict';

const GH_API = 'https://api.github.com';
const GH_TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
const GH_REPO = process.env.GITHUB_REPOSITORY || ''; // "owner/repo"

function ghEnabled() {
  return Boolean(GH_TOKEN && GH_REPO);
}

async function ghApi(apiPath, options = {}) {
  if (!ghEnabled()) throw new Error('GITHUB_TOKEN/GITHUB_REPOSITORY manquant');
  const res = await fetch(GH_API + apiPath, {
    ...options,
    headers: {
      'Authorization': 'Bearer ' + GH_TOKEN,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      'User-Agent': 'immos-auto-debug-agent',
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error('GitHub ' + res.status + ' ' + apiPath + ' : ' + body.slice(0, 300));
  }
  if (res.status === 204) return null;
  return res.json();
}

/**
 * Retourne la première PR ouverte qui touche le fichier donné, ou null.
 * Parcourt jusqu'à 30 PRs ouvertes.
 */
async function findOpenPRForFile(file) {
  if (!ghEnabled()) return null;
  try {
    const prs = await ghApi('/repos/' + GH_REPO + '/pulls?state=open&per_page=30');
    if (!Array.isArray(prs)) return null;
    for (const pr of prs) {
      try {
        const files = await ghApi('/repos/' + GH_REPO + '/pulls/' + pr.number + '/files?per_page=100');
        if (Array.isArray(files) && files.some(f => f.filename === file)) {
          return { number: pr.number, html_url: pr.html_url, title: pr.title, head: pr.head?.ref };
        }
      } catch (e) {
        console.log('[agent] ⚠️  lecture files PR #' + pr.number + ' échouée :', e.message);
      }
    }
  } catch (err) {
    console.log('[agent] ⚠️  findOpenPRForFile :', err.message);
  }
  return null;
}

async function commentOnPR(prNumber, body) {
  if (!ghEnabled()) return false;
  try {
    await ghApi('/repos/' + GH_REPO + '/issues/' + prNumber + '/comments', {
      method: 'POST',
      body: JSON.stringify({ body }),
    });
    console.log('[agent] 💬 commentaire posté sur PR #' + prNumber);
    return true;
  } catch (err) {
    console.log('[agent] ⚠️  commentOnPR #' + prNumber + ' :', err.message);
    return false;
  }
}

/**
 * Ouvre une PR depuis `branch` vers `base`. Retourne { number, html_url } ou null.
 */
async function openPR({ branch, title, body, base }) {
  if (!ghEnabled()) return null;
  try {
    const data = await ghApi('/repos/' + GH_REPO + '/pulls', {
      method: 'POST',
      body: JSON.stringify({ title, body, head: branch, base: base || 'mvp2' }),
    });
    if (data && data.number) {
      console.log('[agent] 🔀 PR ouverte #' + data.number + ' : ' + data.html_url);
      return { number: data.number, html_url: data.html_url };
    }
  } catch (err) {
    console.log('[agent] ⚠️  openPR échoué :', err.message);
  }
  return null;
}

/**
 * Vérifie que Railway répond bien 200 sur GET $APP_URL/api/health.
 * Timeout 15s, 1 seul essai (pas de retry — l'agent tourne en CI).
 */
async function checkRailwayHealth(appUrl) {
  if (!appUrl) return { ok: false, status: 0, error: 'APP_URL manquant' };
  try {
    const res = await fetch(appUrl + '/api/health', {
      signal: AbortSignal.timeout(15000),
    });
    return { ok: res.status === 200, status: res.status };
  } catch (err) {
    return { ok: false, status: 0, error: err.message };
  }
}

/**
 * Parse la ligne "Tests  X passed (Y)" de Vitest.
 * Supporte les formats :
 *   - "Tests  9 passed (9)"
 *   - "Tests  2 failed | 7 passed (9)"
 *   - "Tests  1 failed | 7 passed | 1 skipped (9)"
 * Retourne { passed, failed, skipped, total } ou null.
 */
function parseVitestSummary(output) {
  if (!output) return null;
  // Cherche la ligne résumée "Tests  ..."
  const lineMatch = output.match(/Tests\s+([^\n]+)/);
  if (!lineMatch) return null;
  const line = lineMatch[1];
  const failed = parseInt((line.match(/(\d+)\s+failed/) || [])[1] || '0', 10);
  const passed = parseInt((line.match(/(\d+)\s+passed/) || [])[1] || '0', 10);
  const skipped = parseInt((line.match(/(\d+)\s+skipped/) || [])[1] || '0', 10);
  const totalMatch = line.match(/\((\d+)\)/);
  const total = totalMatch ? parseInt(totalMatch[1], 10) : (passed + failed + skipped);
  if (!total && !passed && !failed) return null;
  return { passed, failed, skipped, total };
}

/**
 * Construit le body Markdown d'une PR auto-debug, avec la liste des fixes
 * et le résumé des tests.
 */
function buildPRBody({ applied, testResult, timestamp }) {
  const lines = [
    '## ImmOS auto-debug — ' + timestamp,
    '',
    'Pull request générée automatiquement par `scripts/immos-agent.js`.',
    '',
    '### Fixes appliqués (' + applied.length + ')',
    ...applied.map(a => '- `' + a.file + '`' + (a.line ? ':' + a.line : '')
      + '\n  - ' + (a.explanation || '')
      + '\n  - confidence=' + a.confidence),
    '',
    '### Tests',
    testResult
      ? '`' + testResult.passed + '/' + testResult.total + ' passed`'
        + (testResult.failed ? ' — ' + testResult.failed + ' failed' : '')
      : '_Résultat non parsé._',
    '',
    '_Voir `reports/` dans l\'artifact `auto-debug-report` pour le détail complet._',
  ];
  return lines.join('\n');
}

module.exports = {
  ghEnabled,
  ghApi,
  findOpenPRForFile,
  commentOnPR,
  openPR,
  checkRailwayHealth,
  parseVitestSummary,
  buildPRBody,
  GH_REPO,
};
