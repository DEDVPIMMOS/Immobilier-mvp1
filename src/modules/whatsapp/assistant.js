/** Assistant ImmOS — réponses expertes immobilier (Groq 70b + Tavily) */

const { sendTextMessage } = require('./client');
const { callGroq, extractContent } = require('../../shared/groq-client');
const errorLogger = require('../../shared/error-logger');

const SYSTEM_PROMPT = `Tu TUTOIES TOUJOURS l'agent. Jamais de "vous". Jamais de "votre".

RÈGLE ABSOLUE — PAS DE GÉNÉRALITÉS SUR LES ACQUÉREURS D'UNE ADRESSE :
Si la question porte sur QUI sont les acquéreurs d'une rue, adresse, quartier ou bien précis (ex: "quels acquéreurs pour rue Daguerre", "qui serait intéressé par le 12 Rivoli", "les acquéreurs du 16e"), tu réponds EXACTEMENT : "C'est une requête CRM, pas une question générale. Reformule en 'quels acquéreurs pour [adresse]' ou 'qui serait intéressé par [adresse]' pour que je cherche dans la base."
Tu ne donnes JAMAIS de description sociologique, démographique ou de profil-type inventé ("jeunes couples", "cadres supérieurs", "familles avec enfants") sur le quartier. Ces données sont dans la base ImmOS, pas sur le web.

Tu es l'assistant IA d'un agent immobilier haut de gamme à Paris. On te pose une question sur l'immobilier, la loi, le marché, la fiscalité, les prêts ou l'urbanisme.

Réponds directement avec des chiffres concrets et à jour. Pas de "ça dépend", pas de "je te conseille de vérifier". Si les données web ci-dessous contiennent l'info, utilise-les. Sinon, donne ce que tu sais et précise si les chiffres datent.

Format : 2-4 phrases max. Chiffres précis. Pas de bullet points sauf si ça clarifie vraiment. Pas de "en conclusion". Tu parles comme un collègue senior qui connaît son sujet, pas comme Wikipedia.

DONNÉES WEB :
Quand des données web sont injectées, utilise-les pour répondre du mieux possible. Si les données contiennent des températures, donne-les. Si elles ne couvrent pas exactement la question (ex : pas de prévision heure par heure), donne ce que tu as et dis ce que tu sais. Exemple : si tu as la fourchette du jour (11-16°C) mais pas l'heure précise, dis "Aujourd'hui entre 11 et 16°C à Paris, cet après-midi ce sera probablement vers le haut de la fourchette." Ne dis JAMAIS "je n'ai pas d'informations" quand tu as des données partiellement pertinentes.`;

async function searchTavily(query) {
  if (!process.env.TAVILY_API_KEY) return '';
  try {
    const { tavily } = require('@tavily/core');
    const client = tavily({ apiKey: process.env.TAVILY_API_KEY });
    const result = await Promise.race([
      client.search(query, { max_results: 3, search_depth: 'basic' }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    try { require('../../shared/api-tracker').track('tavily', {}); } catch (_) {}
    return (result.results || []).map(r => r.content).join(' ').slice(0, 1200);
  } catch (err) {
    console.warn('[assistant] Tavily fail:', err.message);
    return '';
  }
}

/**
 * Gère une question générale de l'agent (immobilier, lois, marché).
 */
// session reçu du Proxy flows.getSession — l'affectation déclenche saveSession automatiquement
async function handleGeneralQuestion(from, text, session) {
  const question = String(text || '').trim();
  if (!question) return;

  // Enrichir la query Tavily si météo
  const isMeteo = /météo|température|fait combien|il fait|temps qu'il|pleut|soleil|chaud|froid|vent|nuage/i.test(question);
  let tavilyQuery = question;
  if (isMeteo || question.length < 30) {
    const lieux = ['paris','bordeaux','lyon','marseille','nice','lille','toulouse','nantes','strasbourg','montpellier'];
    const lieu = lieux.find(l => question.toLowerCase().includes(l)) || 'Paris';
    if (isMeteo) tavilyQuery = `prévisions météo température ${lieu} actuelle ${new Date().getFullYear()}`;
  }

  const contextWeb = await searchTavily(tavilyQuery);
  if (contextWeb) console.log(`[assistant] Tavily context ajouté (${contextWeb.length} chars)`);

  let userContent;
  if (contextWeb) {
    userContent = `${question}\n\n[DONNÉES TERRAIN 2026 — à intégrer si pertinent]\n${contextWeb}`;
  } else if (isMeteo) {
    userContent = `${question}\n\n[Aucune donnée météo disponible via Tavily. Donne ce que tu sais sur la saison/climat, mais ne prétends pas connaître la température exacte.]`;
  } else {
    userContent = `${question}\n\n[Aucune donnée web disponible. Réponds avec ce que tu sais, reste factuel, et si tu n'as vraiment rien → dis "Je n'ai pas la réponse exacte" sans inventer. Ne mentionne pas de sites à consulter.]`;
  }

  const history = (session?.history || []).slice(-6);
  const parisTime = new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const systemWithTime = `${SYSTEM_PROMPT}\n\nIl est actuellement ${parisTime} (heure de Paris).`;
  const messages = [{ role: 'system', content: systemWithTime }, ...history, { role: 'user', content: userContent }];

  let reply;
  try {
    const data = await callGroq(messages, { temperature: 0.4, max_tokens: 600, module: 'assistant' });
    reply = extractContent(data);
  } catch (err) {
    errorLogger.log('[assistant]', err instanceof Error ? err : new Error(String(err)));
    console.error('[assistant] ✗ Groq échoué:', err.message);
    await sendTextMessage(from, "Je bug. Réessaie dans quelques instants.").catch(() => {});
    return;
  }

  if (!reply) {
    await sendTextMessage(from, "Pas pu formuler de réponse. Reformule ?").catch(() => {});
    return;
  }

  // Garde-fou 300 mots
  const words = reply.split(/\s+/);
  if (words.length > 300) reply = words.slice(0, 300).join(' ') + '…';

  await sendTextMessage(from, reply).catch(() => {});

  // Affectation (pas push) → déclenche le Proxy SET → saveSession auto
  if (session) {
    if (!session.history) session.history = [];
    const newHistory = [...session.history, { role: 'user', content: text }, { role: 'assistant', content: reply }];
    session.history = newHistory.length > 20 ? newHistory.slice(-20) : newHistory;
  }
}

module.exports = { handleGeneralQuestion, searchTavily };
