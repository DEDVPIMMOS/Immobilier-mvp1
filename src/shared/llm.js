/**
 * services/llm.js
 * Appels LLM (Groq llama-3.3-70b) pour génération CR, relances, analyses
 */

const GROQ_API_KEY = process.env.GROQ_API_KEY;

/**
 * Analyse rapide d'une dictée (< 90s)
 * @param {string} transcript - Transcription brute
 * @returns {Promise<Object>} - Analyse structurée
 */
async function analyzeDictation(transcript) {
  const prompt = `Analyse cette dictée d'agent immobilier (60-90 secondes).
Extraire UNIQUEMENT ces éléments sous forme de JSON :
{
  "points_forts": "ce qui a plu, ou null",
  "points_faibles": "objections mentionnées, ou null",
  "verbatim": "phrase exacte importante dite par l'acquéreur, ou null",
  "budget": "montant ou fourchette mentionnée, ou null",
  "timing": "quand veut-il décider, ou null",
  "concurrence": "autres biens/agences mentionnés, ou null",
  "next_step": "ce qui est convenu avec l'acquéreur, ou null"
}
Si un élément n'est pas mentionné, mettre null.
Transcript : """${(transcript || '').slice(0, 8000)}"""`;

  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${GROQ_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.1,
      max_tokens: 800,
    }),
  });

  if (!res.ok) throw new Error('Groq: ' + (await res.text()));

  const data = await res.json();
  const raw = data.choices?.[0]?.message?.content || '{}';
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return {};

  try {
    return JSON.parse(jsonMatch[0]);
  } catch (_) {
    return {};
  }
}

/**
 * Génération de relance personnalisée
 * @param {Object} params - Paramètres (acquereur, context, type_action, etc.)
 * @returns {Promise<string>} - Texte de relance
 */
async function genererRelance(params) {
  const { acquereur, context, type_action, agent_style } = params;

  const prompt = `Tu es un assistant IA pour agent immobilier de luxe. Génère une relance ultra-personnalisée.

ACQUÉREUR :
${JSON.stringify(acquereur, null, 2)}

CONTEXTE :
${context || 'Relance standard'}

TYPE : ${type_action || 'relance_douce'}
STYLE AGENT : ${agent_style || 'professionnel'}

CONSIGNES :
- Reprendre verbatim exact si disponible
- Ton chaleureux mais pro
- Max 120 mots
- Pas de formule générique
- Call-to-action clair

RELANCE :`;

  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${GROQ_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.4,
      max_tokens: 800,
    }),
  });

  if (!res.ok) throw new Error('Groq: ' + (await res.text()));

  const data = await res.json();
  return (data.choices?.[0]?.message?.content || '').trim();
}

module.exports = {
  analyzeDictation,
  genererRelance,
};
