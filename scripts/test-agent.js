/**
 * scripts/test-agent.js — Tests du pivot agent conversationnel (2026-07-24).
 *
 * RÉEL : Groq (LLM), Supabase (lecture + sessions du numéro de TEST), API Snapss (lecture seule
 * sous la clé env). MOCKÉ : envoi WhatsApp (aucun message ne part), transcription (pas de vrai
 * audio), pipeline CR (aucune ligne calls), écritures CRM (spies — et SNAPSS_CRM_WRITE_MODE=off
 * forcé en ceinture+bretelles). Closer de test injecté via closers._setClosersForTest.
 *
 * Lancer : node scripts/test-agent.js   (exit 0 = OK, 1 = échec)
 */

'use strict';
require('dotenv').config();
process.env.IMMOS_AGENT = 'on';
process.env.SNAPSS_CRM_WRITE_MODE = 'off'; // jamais d'écriture CRM réelle depuis un test

// Timeout dur global (les modules ouvrent des setInterval → exit explicite obligatoire).
setTimeout(() => { console.error('⏱️ TIMEOUT GLOBAL (5 min) — un test est bloqué'); process.exit(1); }, 5 * 60 * 1000);

const FROM = '33600000099'; // numéro de test — sessions isolées par ce numéro

// ------------------------------------------------- 1. mock WhatsApp AVANT tout require
const clientPath = require.resolve('../src/modules/whatsapp/client.js');
const sent = [];
const waMock = new Proxy({}, {
  get(_t, prop) {
    if (prop === 'sendTextMessage') return async (to, text) => { sent.push({ kind: 'text', to, text: String(text) }); return { ok: true }; };
    if (prop === 'sendQuickReplyButtons') return async (to, body, buttons) => { sent.push({ kind: 'buttons', to, text: String(body), buttons }); return { ok: true }; };
    if (prop === 'downloadMedia') return async () => Buffer.from('fake-audio-test');
    return async () => ({});
  },
});
require.cache[clientPath] = { id: clientPath, filename: clientPath, loaded: true, exports: waMock };

// ------------------------------------------------- 2. closer de test (clé réelle, lecture seule)
const closersMod = require('../src/modules/snapss/closers');
const CLOSER = { numero: FROM, apiKey: process.env.SNAPSS_CRM_API_KEY, nom: 'TestAgent' };
// Le hook de test attend le format LIGNE DE TABLE (snapss_api_key, actif) — pas le format closer.
closersMod._setClosersForTest(new Map([[FROM, { snapss_api_key: process.env.SNAPSS_CRM_API_KEY, nom: 'TestAgent', actif: true }]]));

// ------------------------------------------------- 3. spies (AVANT le require de l'agent)
const transcribeMod = require('../src/modules/calls/transcribe');
let fakeTranscript = null; // non-null → transcription mockée
const origTranscribe = transcribeMod.transcribeAudio;
transcribeMod.transcribeAudio = async (...args) => {
  if (fakeTranscript === null) return origTranscribe(...args);
  return {
    transcript_raw: fakeTranscript, transcript_diarized: `[Locuteur 0]: ${fakeTranscript}`,
    utterances: [{ speaker: 0, transcript: fakeTranscript, start: 0, end: 5 }], words: [],
    audio_duration_sec: 5, diarisation_fiable: false,
  };
};

const pipeMod = require('../src/modules/calls/pipeline');
const pipeCalls = [];
pipeMod.processCall = async (_buf, msgId, _mime, pre) => {
  pipeCalls.push({ msgId, hasPre: !!pre });
  return { callId: 'test-call', analysis: null, feedback: '🧪 [test] feedback pipeline CR', duration: 5 };
};

const crmMod = require('../src/modules/snapss/crm-sync');
const crmWrites = [];
crmMod.writeStatut = async (id, statut) => { crmWrites.push({ id, statut }); return { ok: true, simulated: true, statut }; };

const snapssClient = require('../src/modules/snapss/client');
const noteWrites = [];
snapssClient.postLeadNote = async (...a) => { noteWrites.push(a); return { ok: true }; };

const tools = require('../src/modules/snapss/agent-tools');
const toolCalls = [];
const origExec = tools.executeTool;
tools.executeTool = async (name, args, ctx) => { toolCalls.push({ name, args }); return origExec(name, args, ctx); };

// Tokens : capte les lignes [agent] tokens: du logger.
const usages = [];
const origLog = console.log.bind(console);
console.log = (...a) => {
  const line = a.join(' ');
  const m = line.match(/\[agent\] tokens: prompt=(\d+) completion=(\d+)/);
  if (m) usages.push({ prompt: +m[1], completion: +m[2] });
  origLog(...a);
};

// ------------------------------------------------- 4. requires APRÈS les spies
const agent = require('../src/modules/snapss/agent');
let hatCalls = 0;
const origHAT = agent.handleAgentTranscript;
agent.handleAgentTranscript = async (...a) => { hatCalls++; return origHAT(...a); };
const callsHandler = require('../src/modules/whatsapp/calls-handler');
const { saveSession, clearSession, getSession } = require('../src/modules/whatsapp/session-store');
const { getPipelineContext } = require('../src/modules/snapss/agent-prompt');

// ------------------------------------------------- harnais
let pass = 0, fail = 0;
const latences = [];
function check(name, cond, extra) {
  if (cond) { pass++; origLog(`  ✅ ${name}`); }
  else { fail++; origLog(`  ❌ ${name}${extra ? ` — ${extra}` : ''}`); }
}
function resetCapture() { sent.length = 0; toolCalls.length = 0; }
function lastText() { return sent.length ? sent[sent.length - 1].text : ''; }
async function chrono(label, fn) {
  const t0 = Date.now();
  const r = await fn();
  const ms = Date.now() - t0;
  latences.push({ label, ms });
  origLog(`  ⏱️ ${label}: ${(ms / 1000).toFixed(1)}s`);
  return r;
}

(async () => {
  origLog('=== TEST AGENT IMMOS (pivot 2026-07-24) ===\n');
  await clearSession(FROM);

  // Lead réel pour les tests 3/8/9 (lecture seule, snapshot du closer de test = clé env).
  const pc = await getPipelineContext(CLOSER);
  const leadRow = pc.rows.find((r) => r.statut === 'APPELER' && r.nom_entreprise) || pc.rows.find((r) => r.nom_entreprise);
  const LEAD = leadRow ? leadRow.nom_entreprise : null;
  origLog(`Lead de test : ${LEAD || 'AUCUN (snapshot vide — tests lead dégradés)'} · ${pc.rows.length} leads scopés\n`);

  // ---- Test 1 : texte libre basique (pas d'outil attendu)
  origLog('T1 — texte libre « il fait quelle heure ? »');
  resetCapture();
  const ok1 = await chrono('texte libre', () => agent.handleAgentText(FROM, 'il fait quelle heure ?'));
  check('T1 consommé par l\'agent', ok1 === true);
  check('T1 une réponse est partie', sent.some((s) => s.kind === 'text' && s.text.length > 3), lastText());
  check('T1 aucun outil appelé', toolCalls.length === 0, JSON.stringify(toolCalls.map((t) => t.name)));

  // ---- Test 2 : sprint en langage naturel
  origLog('\nT2 — « lance-moi un sprint de 15 sur les restos »');
  resetCapture();
  await chrono('lancement sprint NL', () => agent.handleAgentText(FROM, 'lance-moi un sprint de 15 sur les restos'));
  const t2 = toolCalls.find((t) => t.name === 'lancer_sprint');
  check('T2 outil lancer_sprint appelé', !!t2, JSON.stringify(toolCalls.map((t) => t.name)));
  check('T2 nombre=15', t2 && Number(t2.args.nombre) === 15, t2 && JSON.stringify(t2.args));
  check('T2 filtre resto transmis', t2 && /resto|restaurant/i.test(String(t2.args.filtre || '')), t2 && JSON.stringify(t2.args));
  check('T2 le tunnel a répondu (cartes, hors-créneau ou file vide)', sent.length > 0, 'aucun message');
  await clearSession(FROM);

  // ---- Test 3 : question sur un lead réel
  origLog(`\nT3 — question lead « ${LEAD} il en est où ? »`);
  resetCapture();
  if (LEAD) {
    await chrono('question lead (fetch fiche)', () => agent.handleAgentText(FROM, `${LEAD} il en est où ?`));
    check('T3 outil chercher_lead appelé', toolCalls.some((t) => t.name === 'chercher_lead'), JSON.stringify(toolCalls.map((t) => t.name)));
    check('T3 une réponse est partie', sent.some((s) => s.kind === 'text' && s.text.length > 10), lastText());
  } else { check('T3 SKIP (pas de lead)', false, 'snapshot vide'); }

  // ---- Test 4 : pipeline overview
  origLog('\nT4 — « c\'est quoi mon pipeline aujourd\'hui ? »');
  resetCapture();
  await chrono('pipeline overview', () => agent.handleAgentText(FROM, 'c\'est quoi mon pipeline aujourd\'hui ?'));
  check('T4 réponse envoyée', sent.some((s) => s.kind === 'text'), 'aucun message');
  check('T4 la réponse contient des chiffres', /\d/.test(lastText()), lastText());

  // ---- Test 5 : boutons = jamais l'agent (structurel)
  origLog('\nT5 — boutons court-circuités (structurel)');
  const fs = require('fs');
  const routesSrc = fs.readFileSync(require.resolve('../src/modules/whatsapp/routes.js'), 'utf8');
  const btnSrc = fs.readFileSync(require.resolve('../src/modules/whatsapp/button-handlers.js'), 'utf8');
  check('T5 branche interactive AVANT le hook agent dans routes.js',
    routesSrc.indexOf("type === 'interactive'") !== -1 && routesSrc.indexOf("type === 'interactive'") < routesSrc.indexOf('handleAgentText'));
  check('T5 button-handlers sans référence agent', !/agent/i.test(btnSrc.replace(/\/\/[^\n]*/g, '').match(/require\([^)]*\)/g).join('')));

  // ---- Test 6 : vocal PENDANT un sprint → pipeline CR direct, pas d'agent
  origLog('\nT6 — vocal pendant sprint actif → CR direct');
  await saveSession(FROM, { state: 'idle', tunnel: { ids: ['00000000-0000-0000-0000-000000000000'], n: 1, counts: {}, premieresVues: [], reportes: [] } });
  fakeTranscript = 'Je viens d\'avoir le prospect au téléphone, il veut réfléchir.';
  const hat0 = hatCalls, pipe0 = pipeCalls.length;
  resetCapture();
  await callsHandler.handleCallAudio({ from: FROM, id: 'wamid_test6', audio: { id: 'media6', mime_type: 'audio/ogg' } });
  check('T6 agent PAS appelé', hatCalls === hat0, `hatCalls=${hatCalls - hat0}`);
  check('T6 pipeline CR appelé', pipeCalls.length === pipe0 + 1, `pipe=${pipeCalls.length - pipe0}`);
  await clearSession(FROM);

  // ---- Test 7 : vocal HORS sprint → agent (question) puis (CR)
  origLog('\nT7a — vocal hors sprint : question → agent répond, pas de CR');
  fakeTranscript = 'Est-ce que tu penses que je devrais rappeler les prospects plutôt le matin ou l\'après-midi ?';
  const hat1 = hatCalls, pipe1 = pipeCalls.length;
  resetCapture();
  await chrono('vocal question', () => callsHandler.handleCallAudio({ from: FROM, id: 'wamid_test7a', audio: { id: 'media7a', mime_type: 'audio/ogg' } }));
  check('T7a agent appelé sur le transcript', hatCalls === hat1 + 1);
  check('T7a PAS de pipeline CR', pipeCalls.length === pipe1, `pipe=${pipeCalls.length - pipe1}`);
  check('T7a réponse envoyée', sent.some((s) => s.kind === 'text' && s.text.length > 10), lastText());

  origLog('\nT7b — vocal hors sprint : récit d\'appel → traiter_compte_rendu → pipeline CR');
  fakeTranscript = 'Alors je viens d\'avoir le patron de la boulangerie Martin, il était intéressé mais il veut voir avec son associé, il m\'a dit de le rappeler mercredi prochain.';
  const pipe2 = pipeCalls.length;
  resetCapture();
  await chrono('vocal CR', () => callsHandler.handleCallAudio({ from: FROM, id: 'wamid_test7b', audio: { id: 'media7b', mime_type: 'audio/ogg' } }));
  const t7b = toolCalls.find((t) => t.name === 'traiter_compte_rendu');
  check('T7b outil traiter_compte_rendu appelé', !!t7b, JSON.stringify(toolCalls.map((t) => t.name)));
  check('T7b pipeline CR appelé SANS re-transcription', pipeCalls.length === pipe2 + 1 && pipeCalls[pipeCalls.length - 1].hasPre === true, JSON.stringify(pipeCalls.slice(-1)));
  fakeTranscript = null;
  await clearSession(FROM);

  // ---- Test 8 : garde-fou CRM
  origLog('\nT8 — garde-fou CRM (jamais d\'écriture sans « oui » explicite)');
  resetCapture();
  if (LEAD) {
    await agent.handleAgentText(FROM, `je me demande si ${LEAD} mériterait pas d'être passé en PERDU, t'en penses quoi ?`);
    check('T8 message ambigu → AUCUNE écriture statut', crmWrites.length === 0, JSON.stringify(crmWrites));
    check('T8 message ambigu → AUCUNE note', noteWrites.length === 0);
    resetCapture();
    await agent.handleAgentText(FROM, `passe ${LEAD} en PERDU`);
    const confirmAsked = sent.some((s) => /confirmes/i.test(s.text));
    check('T8 demande explicite → question de confirmation, toujours 0 écriture', confirmAsked && crmWrites.length === 0, `confirm=${confirmAsked} writes=${JSON.stringify(crmWrites)}`);
    if (confirmAsked) {
      resetCapture();
      await agent.handleAgentText(FROM, 'oui');
      check('T8 « oui » → écriture (spy, statut PERDU)', crmWrites.length === 1 && crmWrites[0].statut === 'PERDU', JSON.stringify(crmWrites));
      check('T8 compte-rendu envoyé au closer', /CRM/.test(lastText()), lastText());
    } else { check('T8 SKIP oui (pas de confirmation posée)', false); }
  } else { check('T8 SKIP (pas de lead)', false); }
  await clearSession(FROM);

  // ---- Test 9 : mémoire de session
  origLog('\nT9 — mémoire de session (2 messages liés)');
  resetCapture();
  if (LEAD) {
    await agent.handleAgentText(FROM, `parle-moi de ${LEAD}`);
    const rep1 = lastText();
    resetCapture();
    await agent.handleAgentText(FROM, 'et il faudrait le rappeler quand à ton avis ?');
    const rep2 = lastText();
    const sess = await getSession(FROM);
    check('T9 historique persisté (≥ 4 entrées)', Array.isArray(sess.agent_history) && sess.agent_history.length >= 4, `len=${(sess.agent_history || []).length}`);
    check('T9 le 2e message obtient une réponse en contexte', rep2.length > 10, rep2);
    origLog(`  · rep1: ${rep1.slice(0, 120)}`);
    origLog(`  · rep2: ${rep2.slice(0, 120)}`);
  } else { check('T9 SKIP (pas de lead)', false); }
  await clearSession(FROM);

  // ---- Test 10 : Groq down
  origLog('\nT10 — Groq down → message d\'erreur propre');
  const savedKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = '';
  resetCapture();
  const ok10 = await agent.handleAgentText(FROM, 'ça va ?');
  process.env.GROQ_API_KEY = savedKey;
  check('T10 consommé sans crash', ok10 === true);
  check('T10 message d\'erreur propre', /tête IA|réessaie/i.test(lastText()), lastText());
  await clearSession(FROM);

  // ---- bilan
  origLog('\n=== BILAN ===');
  origLog(`✅ ${pass} OK · ❌ ${fail} KO`);
  origLog('\nLatences mesurées :');
  for (const l of latences) origLog(`  - ${l.label}: ${(l.ms / 1000).toFixed(1)}s`);
  if (usages.length) {
    const avgP = Math.round(usages.reduce((s, u) => s + u.prompt, 0) / usages.length);
    const maxP = Math.max(...usages.map((u) => u.prompt));
    origLog(`\nTokens (par appel LLM agent, ${usages.length} appels) : prompt moyen=${avgP}, max=${maxP}, completion moyen=${Math.round(usages.reduce((s, u) => s + u.completion, 0) / usages.length)}`);
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('CRASH TEST:', e); process.exit(1); });
