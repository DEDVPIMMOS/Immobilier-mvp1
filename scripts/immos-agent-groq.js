/**
 * scripts/immos-agent-groq.js
 * Extraction fichier/ligne depuis le stack trace, lecture safe,
 * garde-fous de blocage, et appel Groq pour l'analyse d'erreur.
 * Extrait de immos-agent.js pour tenir < 400 lignes par fichier.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GROQ_MODEL = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const CLAUDE_MODEL = 'claude-opus-4-5';
const MAX_FILE_LINES = 400;

// Paths exacts OU préfixes de répertoire (avec /) forçant needs_review.
const BLOCKED_PATHS = [
  'src/modules/whatsapp/flows.js',
  'src/modules/pipeline/upload.js',
  'server.js',
  'src/modules/relance/',
  'src/modules/scoring/',
  'src/modules/pipeline/',
];

/**
 * Extrait { file, line } depuis le stack trace d'une erreur.
 * Accepte les paths avec espaces. Vérifie l'existence sur disque.
 */
function extractFileLocation(err) {
  const text = (err.line || '') + '\n' + (err.stack || '') + '\n' + (err.message || '');
  const matches = [...text.matchAll(/([^():\n]+\.js):(\d+):(\d+)/g)];
  for (const m of matches) {
    let file = m[1].trim();
    const lineNum = parseInt(m[2], 10);
    if (!file || file.includes('node_modules')) continue;
    file = file.replace(/\\/g, '/');
    if (path.isAbsolute(file)) {
      if (!file.startsWith(ROOT)) continue;
      file = path.relative(ROOT, file);
    }
    const abs = path.resolve(ROOT, file);
    if (!abs.startsWith(ROOT) || !fs.existsSync(abs)) continue;
    return { file, line: lineNum };
  }
  return null;
}

function readFileSafe(relPath) {
  try {
    const abs = path.resolve(ROOT, relPath);
    if (!abs.startsWith(ROOT) || !fs.existsSync(abs)) return null;
    return { abs, content: fs.readFileSync(abs, 'utf8') };
  } catch { return null; }
}

/**
 * Un fichier est bloqué s'il matche un path exact, un préfixe de répertoire,
 * ou s'il dépasse MAX_FILE_LINES.
 */
function isBlocked(relPath, lineCount) {
  for (const p of BLOCKED_PATHS) {
    if (p.endsWith('/')) {
      if (relPath.startsWith(p)) return true;
    } else if (relPath === p) {
      return true;
    }
  }
  if (lineCount > MAX_FILE_LINES) return true;
  return false;
}

// ─── Claude API ─────────────────────────────────────────────────────
async function callClaudeForFix(errorContext, fileContent, filePath) {
  if (!ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY absent');
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: CLAUDE_MODEL,
      max_tokens: 2000,
      system: `Tu es un expert Node.js/Express. Tu corriges des bugs dans ImmOS,
un SaaS IA pour agences immobilières. Stack : Node.js, Supabase, Groq, WhatsApp
Business API, Railway. Réponds UNIQUEMENT avec le code corrigé du fichier,
sans explication, sans markdown, sans backticks. Juste le code brut prêt à
être écrit dans le fichier.`,
      messages: [{
        role: 'user',
        content: `Fichier : ${filePath}\n\nErreur détectée :\n${errorContext}\n\nContenu actuel du fichier :\n${fileContent}\n\nCorrige ce bug. Retourne le fichier complet corrigé.`,
      }],
    }),
    signal: AbortSignal.timeout(120000),
  });
  const data = await res.json();
  if (!res.ok) throw new Error('Claude API ' + res.status + ': ' + JSON.stringify(data).slice(0, 400));
  if (!data.content?.[0]?.text) throw new Error('Claude API: réponse vide');
  return { text: data.content[0].text, tokens: data.usage?.output_tokens || 0 };
}

// ─── Prompt Groq ────────────────────────────────────────────────────
const SYSTEM_PROMPT = `Tu es un agent de debug pour ImmOS, un SaaS Node.js/Express pour agences immobilières.
Règles absolues :
- Ne jamais modifier les fichiers de plus de 400 lignes sans découper d'abord
- Ne jamais toucher aux variables d'environnement
- Ne jamais modifier server.js directement — passer par src/modules/
- Toujours conserver la logique WhatsApp/Groq/Supabase existante
- Un fix = un seul fichier modifié maximum
- Si le fix nécessite plus d'un fichier → signaler seulement, ne pas appliquer
Consignes produit ImmOS à respecter :
- Les relances sont frein-first (3 modes : lever_frein, pivoter, porte_ouverte)
- Le scoring reste dans les bornes définies (1/3/6/9)
- Le webhook WhatsApp est sacré — ne jamais casser la réception des messages
Format de réponse UNIQUEMENT en JSON (aucun texte hors JSON) :
{
  "file": "chemin relatif du fichier à modifier",
  "patch": "le nouveau contenu complet du fichier",
  "confidence": 0.0-1.0,
  "explanation": "explication en français du fix",
  "needs_review": true/false
}`;

async function askGroq(userPrompt) {
  if (!GROQ_API_KEY) throw new Error('GROQ_API_KEY manquant');
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + GROQ_API_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.1,
      max_tokens: 4000,
      response_format: { type: 'json_object' },
    }),
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error('Groq ' + res.status + ': ' + body.slice(0, 400));
  }
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content || '';
  try { return JSON.parse(content); }
  catch (e) { throw new Error('Groq JSON parse: ' + e.message); }
}

/**
 * Analyse une erreur via Groq. Retourne :
 *   - { skipped: '...', ... } si rien à faire
 *   - { analyzed: true, file, line, abs, error, result } si Groq a répondu
 */
async function analyzeError(err) {
  const loc = extractFileLocation(err);
  if (!loc) return { skipped: 'no_file_in_stack', error: err };
  const fileInfo = readFileSafe(loc.file);
  if (!fileInfo) return { skipped: 'file_not_found', file: loc.file, line: loc.line, error: err };

  const lineCount = fileInfo.content.split('\n').length;
  const blocked = isBlocked(loc.file, lineCount);

  const userPrompt = [
    'Erreur détectée en production :',
    '- Module : ' + (err.module || 'inconnu'),
    '- Message : ' + (err.message || ''),
    '- Stack : ' + (err.line || ''),
    '- Horodatage : ' + (err.time || ''),
    '',
    'Fichier concerné : ' + loc.file + ':' + loc.line + ' (' + lineCount + ' lignes)',
    blocked ? '⚠️  Fichier/module protégé (blacklisté ou >400 lignes). Mets needs_review=true et ne propose pas de patch.' : '',
    '',
    'Contenu actuel du fichier :',
    '```js',
    fileInfo.content,
    '```',
    '',
    'Propose un fix au format JSON strict (cf. prompt système).',
  ].filter(Boolean).join('\n');

  let fixProvider = 'groq';
  let claudeTokens = 0;
  try {
    let result;
    if (ANTHROPIC_API_KEY) {
      try {
        const errorContext = [
          'Module : ' + (err.module || 'inconnu'),
          'Message : ' + (err.message || ''),
          'Stack : ' + (err.line || ''),
          'Horodatage : ' + (err.time || ''),
          'Fichier : ' + loc.file + ':' + loc.line,
        ].join('\n');
        const claude = await callClaudeForFix(errorContext, fileInfo.content, loc.file);
        claudeTokens = claude.tokens;
        fixProvider = 'claude';
        result = {
          file: loc.file,
          patch: claude.text,
          confidence: 0.9,
          explanation: 'Fix généré par Claude API (' + claudeTokens + ' tokens)',
          needs_review: blocked,
        };
      } catch (claudeErr) {
        console.log('[agent] Claude API indisponible, fallback Groq —', claudeErr.message);
        result = await askGroq(userPrompt);
      }
    } else {
      console.log('[agent] ⚠️  ANTHROPIC_API_KEY absent — utilisation de Groq');
      result = await askGroq(userPrompt);
    }
    if (blocked) result.needs_review = true;
    return { analyzed: true, file: loc.file, line: loc.line, abs: fileInfo.abs, error: err, result, fixProvider, claudeTokens };
  } catch (err2) {
    return { skipped: 'groq_error', file: loc.file, line: loc.line, error: err, groqError: err2.message };
  }
}

module.exports = {
  extractFileLocation,
  readFileSafe,
  isBlocked,
  BLOCKED_PATHS,
  MAX_FILE_LINES,
  analyzeError,
  askGroq,
  callClaudeForFix,
  SYSTEM_PROMPT,
};
