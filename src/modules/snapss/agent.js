/**
 * snapss/agent.js — Le cerveau conversationnel d'ImmOS (pivot 2026-07-24).
 *
 * Tout texte libre (et vocal hors sprint, transcrit) passe ici quand IMMOS_AGENT=on : un appel
 * Groq 70b avec tools décide — réponse directe OU appel d'outil(s) (agent-tools.js). Les boutons,
 * la confirmation de CR (attente_confirmation_lead) et les vocaux de sprint gardent leurs
 * handlers directs (aucun LLM sur un clic).
 *
 * GARDES :
 *  - L'agent ne prend la main QUE sur les états qu'il possède (repos + agent_confirm_crm).
 *    Tout état de flux existant (tunnel, rédaction, confirmation…) → return false → cascade legacy.
 *  - Confirmation CRM : oui/non traité en DÉTERMINISTE ICI, avant tout LLM. Sans « oui » du
 *    closer, aucune écriture ne part jamais (voir agent-tools.proposerEcritureCrm).
 *  - Groq down → message d'erreur propre ; pour un vocal, repli sur le pipeline CR historique.
 */

const { sendTextMessage } = require('../whatsapp/client');
const { getSession } = require('../whatsapp/flows');
const { saveSession } = require('../whatsapp/session-store');
const { callGroq, extractMessage } = require('../../shared/groq-client');
const { sanitizeForPrompt } = require('../../shared/helpers');
const { resolveCloser, UNKNOWN_MSG } = require('./closers');
const { TOOLS_SPEC, executeTool, executerEcritureCrm, CRM_CONFIRM_TTL_MS } = require('./agent-tools');
const { buildAgentSystemPrompt, getPipelineContext } = require('./agent-prompt');

const MAX_TOOL_ROUNDS = 4;
const HISTORY_MAX = 10; // 5 échanges (closer + agent)
const YES_RE = /^\s*(oui|ok|yes|ouais|valide|confirme|vas.?y|go)\s*[!.]*\s*$/i;
const NO_RE = /^\s*(non|nan|no|annule[rz]?|laisse|stop)\s*[!.]*\s*$/i;

// États que l'agent POSSÈDE. Tout autre état actif = flux existant en cours → pas d'agent.
const AGENT_STATES = [undefined, null, '', 'idle', 'agent_confirm_crm'];

function agentEnabled() { return (process.env.IMMOS_AGENT || 'off').toLowerCase() === 'on'; }

// Anti-réentrance par numéro (même mécanique que le tunnel).
const _inFlight = new Set();

/**
 * Point d'entrée TEXTE (routes.js). @returns {Promise<boolean>} true si consommé.
 */
async function handleAgentText(from, text) {
  if (!agentEnabled()) return false;
  // Salutation PURE (« bonjour immos ») → briefing RDV déterministe existant (rdv-greeting),
  // pas l'agent : format identique, zéro latence. GREETING_RE est ancrée ^…$, tout message
  // plus riche (« bonjour, il en est où Ilias ? ») revient à l'agent.
  try {
    const { GREETING_RE } = require('./rdv-greeting');
    if (GREETING_RE.test(String(text || '').trim())) return false;
  } catch { /* rdv-greeting absent → l'agent prend */ }
  const session = await getSession(from);
  if (!AGENT_STATES.includes(session.state)) return false; // flux existant en cours → cascade legacy

  // --- Garde CRM déterministe : le oui/non du closer ne passe JAMAIS par le LLM. ---
  if (session.state === 'agent_confirm_crm' && session.agent_pending_crm) {
    const pending = session.agent_pending_crm;
    const expired = !pending.at || Date.now() - pending.at > CRM_CONFIRM_TTL_MS;
    session.state = 'idle';
    delete session.agent_pending_crm;
    await saveSession(from, session);
    if (!expired && YES_RE.test(text)) {
      const { closer } = await resolveCloser(from);
      if (!closer) { await sendTextMessage(from, UNKNOWN_MSG).catch(() => {}); return true; }
      try {
        const bilan = await executerEcritureCrm(pending, closer);
        await sendTextMessage(from, `✅ CRM — ${bilan}`).catch(() => {});
      } catch (e) {
        console.error('[agent] écriture CRM KO:', e.message);
        await sendTextMessage(from, '⚠️ Écriture CRM impossible (voir logs). Rien n\'a été perdu, redemande-moi.').catch(() => {});
      }
      return true;
    }
    if (!expired && NO_RE.test(text)) {
      await sendTextMessage(from, 'OK, rien n\'est écrit au CRM.').catch(() => {});
      return true;
    }
    // Autre chose (ou périmé) → proposition abandonnée, le message suit son cours normal.
    return runAgent(from, text, { noteContexte: 'La proposition d\'écriture CRM précédente a été ANNULÉE (le closer est passé à autre chose sans confirmer).' });
  }

  return runAgent(from, text, {});
}

/**
 * Point d'entrée VOCAL HORS SPRINT (calls-handler) : transcript déjà obtenu, audio conservé pour
 * l'outil traiter_compte_rendu. @returns {Promise<boolean>} true si consommé.
 */
async function handleAgentTranscript(from, transcript, crAudio) {
  return runAgent(from, transcript, { vocal: true, crAudio });
}

/**
 * Cœur : construit le contexte, boucle LLM ↔ outils, répond. Ne lève jamais.
 * @returns {Promise<boolean>} true (toujours consommé une fois ici)
 */
async function runAgent(from, text, opts) {
  if (_inFlight.has(from)) {
    await sendTextMessage(from, '⏳ Je traite encore ton message précédent — renvoie celui-ci dans un instant.').catch(() => {});
    return true;
  }
  _inFlight.add(from);
  try {
    return await runAgentInner(from, text, opts);
  } finally {
    _inFlight.delete(from);
  }
}

async function runAgentInner(from, text, opts) {
  const { closer } = await resolveCloser(from);
  if (!closer) { await sendTextMessage(from, UNKNOWN_MSG).catch(() => {}); return true; }

  const session = await getSession(from);
  const history = Array.isArray(session.agent_history) ? session.agent_history.slice(-HISTORY_MAX) : [];
  const userText = sanitizeForPrompt(text, 2000);

  let ctx;
  try { ctx = await getPipelineContext(closer); }
  catch { ctx = { digest: 'PIPELINE INDISPONIBLE', rows: [], sync: { ok: false } }; }

  const system = buildAgentSystemPrompt(closer.nom, ctx.digest, { vocal: !!opts.vocal });
  const messages = [
    { role: 'system', content: system },
    ...history.map((h) => ({ role: h.role, content: h.content })),
    { role: 'user', content: `${opts.noteContexte ? `[${opts.noteContexte}]\n` : ''}${opts.vocal ? '[VOCAL TRANSCRIT] ' : ''}${userText}` },
  ];

  // userText = la demande d'origine, portée jusqu'aux outils (la désambiguïsation la stocke
  // pour reprendre la demande une fois le lead choisi par le closer).
  const toolCtx = { from, closer, crAudio: opts.crAudio || null, userText };
  let lastUsage = null;

  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const resp = await callGroq(messages, {
        tools: TOOLS_SPEC, temperature: 0.4, max_tokens: 700,
        module: 'snapss-agent', timeout: 30000,
      });
      lastUsage = resp.usage || lastUsage;
      const msg = extractMessage(resp);
      if (!msg) break;

      const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      if (!toolCalls.length) {
        const reply = (msg.content || '').trim().replace(/—/g, '-');
        if (!reply) break;
        await sendTextMessage(from, reply).catch(() => {});
        await pushHistory(from, userText, reply);
        logUsage(lastUsage);
        return true;
      }

      // Rejoue le message assistant + les résultats d'outils (format OpenAI/Groq standard).
      messages.push({ role: 'assistant', content: msg.content || null, tool_calls: toolCalls });
      for (const tc of toolCalls) {
        let args = {};
        try { args = JSON.parse(tc.function?.arguments || '{}'); } catch { /* args illisibles → {} */ }
        const name = tc.function?.name || '?';
        console.log(`[agent] outil ${name} ${JSON.stringify(args).slice(0, 200)}`);
        let out;
        try { out = await executeTool(name, args, toolCtx); }
        catch (e) {
          console.error(`[agent] outil ${name} KO:`, e.message);
          out = { toLLM: `L'outil ${name} a échoué (${e.message}). Dis-le au closer simplement.`, terminal: false };
        }
        if (out.terminal) {
          await pushHistory(from, userText, `[action effectuée : ${name}]`);
          logUsage(lastUsage);
          return true; // l'outil a déjà répondu au closer — pas de 2e message LLM
        }
        messages.push({ role: 'tool', tool_call_id: tc.id, content: String(out.toLLM || 'ok') });
      }
    }
    // Boucle épuisée sans réponse exploitable.
    await sendTextMessage(from, 'Je n\'ai pas réussi à conclure — reformule en un mot ce que tu veux ?').catch(() => {});
    await pushHistory(from, userText, '[échec : boucle sans réponse]');
    return true;
  } catch (err) {
    console.error('[agent] LLM KO:', err.message);
    // Vocal : repli HISTORIQUE — un vocal hors sprint redevient un CR classique (jamais perdu).
    if (opts.crAudio) {
      try {
        const r = await executeTool('traiter_compte_rendu', {}, toolCtx);
        if (r.terminal) return true;
      } catch (e) { console.error('[agent] repli CR KO:', e.message); }
    }
    await sendTextMessage(from, '⚠️ Ma tête IA ne répond pas — réessaie dans une minute. Les boutons, « go N » et les vocaux de sprint marchent toujours.').catch(() => {});
    return true;
  }
}

/**
 * Reprise après DÉSAMBIGUÏSATION (disambiguation.js) : le closer a choisi le lead parmi
 * plusieurs candidats → on relance l'agent avec sa demande d'origine + la fiche du lead
 * choisi injectée en contexte (aucun nouvel appel à chercher_lead, données garanties).
 * @returns {Promise<boolean>} true (toujours consommé)
 */
async function resumeAgentWithFiche(from, userText, fiche) {
  return runAgent(from, userText, {
    noteContexte: `DÉSAMBIGUÏSATION FAITE : le closer a choisi le lead. Fiche complète (données outil, fiables) : ${JSON.stringify(fiche)}. Réponds à sa demande avec CES données, sans rappeler chercher_lead.`,
  });
}

/** Mémoire de session : 5 derniers échanges, tronqués (persistés via session-store, TTL 2 h). */
async function pushHistory(from, userText, agentText) {
  try {
    const fresh = await getSession(from);
    const h = Array.isArray(fresh.agent_history) ? fresh.agent_history : [];
    h.push({ role: 'user', content: String(userText).slice(0, 300) });
    h.push({ role: 'assistant', content: String(agentText).slice(0, 400) });
    fresh.agent_history = h.slice(-HISTORY_MAX);
    await saveSession(from, fresh);
  } catch (e) { console.warn('[agent] historique KO:', e.message); }
}

function logUsage(u) {
  if (!u) return;
  console.log(`[agent] tokens: prompt=${u.prompt_tokens} completion=${u.completion_tokens} total=${u.total_tokens}`);
}

module.exports = { handleAgentText, handleAgentTranscript, agentEnabled, AGENT_STATES, resumeAgentWithFiche };
