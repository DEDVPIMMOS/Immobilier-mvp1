/**
 * services/embedding.js
 * Génération d'embeddings vectoriels (OpenAI text-embedding-3-small)
 * + profils acquéreurs pour le matching sémantique
 */

const { supabase } = require('../../shared/supabase');
const { sanitizeForPrompt, groqFetch } = require('../../shared/helpers');

const OPENAI_KEY = () => process.env.OPENAI_API_KEY;

/**
 * Génère un embedding via OpenAI text-embedding-3-small
 * @param {string} text
 * @returns {Promise<number[]>} vecteur 1536 dimensions
 */
async function generateEmbedding(text) {
  if (!OPENAI_KEY()) throw new Error('OPENAI_API_KEY requis pour les embeddings');
  const res = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPENAI_KEY()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'text-embedding-3-small', input: text.slice(0, 8000) }),
  });
  if (!res.ok) { const err = await res.text(); throw new Error(`OpenAI embedding ${res.status}: ${err}`); }
  const data = await res.json();
  return data.data[0].embedding;
}

/**
 * Génère des embeddings en batch (max 2048 inputs)
 * @param {string[]} texts
 * @returns {Promise<number[][]>}
 */
async function generateEmbeddingsBatch(texts) {
  if (!OPENAI_KEY()) throw new Error('OPENAI_API_KEY requis');
  if (!texts.length) return [];
  const batch = texts.slice(0, 2048).map(t => t.slice(0, 8000));
  const res = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPENAI_KEY()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'text-embedding-3-small', input: batch }),
  });
  if (!res.ok) { const err = await res.text(); throw new Error(`OpenAI batch embedding ${res.status}: ${err}`); }
  const data = await res.json();
  return data.data.sort((a, b) => a.index - b.index).map(d => d.embedding);
}

/**
 * Génère un profil acquéreur texte + embedding pour le matching
 * @param {string} acquereurId
 * @param {string|null} [agentId] — si fourni, scope les requêtes au tenant
 * @returns {Promise<{profil_resume: string, embedding: number[]}>}
 */
async function generateAcquereurProfile(acquereurId, agentId) {
  if (!supabase) throw new Error('Supabase non configuré');
  if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY requis');

  // Charger acquéreur
  let acqQ = supabase.from('acquereurs').select('*').eq('id', acquereurId);
  if (agentId) acqQ = acqQ.eq('agent_id', agentId);
  const { data: acq } = await acqQ.single();
  if (!acq) throw new Error('Acquéreur introuvable');

  // Charger dossiers AB
  let dosQ = supabase.from('dossiers_ab').select('bien_id, intention_score, statut, points_forts, points_faibles, dernier_job_id').eq('acquereur_id', acquereurId);
  if (agentId) dosQ = dosQ.eq('agent_id', agentId);
  const { data: dossiers } = await dosQ;

  // Charger CR Manager de chaque job
  const jobIds = (dossiers || []).map(d => d.dernier_job_id).filter(Boolean);
  let crManagers = [];
  if (jobIds.length) {
    let jobsQ = supabase.from('jobs').select('output_internal').in('id', jobIds);
    if (agentId) jobsQ = jobsQ.eq('agent_id', agentId);
    const { data: jobs } = await jobsQ;
    crManagers = (jobs || []).map(j => j.output_internal).filter(Boolean);
  }

  // Agréger points forts et freins
  const allPointsForts = [...new Set((dossiers || []).flatMap(d => d.points_forts || []))];
  const allFreins = [...new Set([...(acq.dealbreakers || []), ...(acq.objections || []), ...(dossiers || []).flatMap(d => d.points_faibles || [])])];

  // Groq → paragraphe profil
  const systemPrompt = `Tu es un analyste immobilier. À partir des données ci-dessous, rédige un profil acquéreur dense et complet en un seul paragraphe. Ce texte sera utilisé pour du matching sémantique avec des annonces immobilières.

Inclus TOUT ce qui est pertinent pour le matching :
- Qui ils sont (âge, profession, situation familiale, nombre d'enfants)
- Ce qu'ils cherchent (type de bien, surface, nombre de pièces)
- Leur budget (idéal et max)
- Les secteurs/arrondissements qui les intéressent
- Ce qui les fait vibrer (luminosité, volumes, cachet, extérieur, vue...)
- Leurs dealbreakers absolus (pas de travaux, besoin ascenseur, parking obligatoire...)
- Leur mode de vie (télétravail, enfants en bas âge, investissement locatif...)
- Leur niveau d'urgence

Rédige UNIQUEMENT le paragraphe descriptif, rien d'autre.`;

  const userContent = `Données acquéreur :
${JSON.stringify({ nom: acq.nom, type_acheteur: acq.type_acheteur, profil_social: acq.profil_social, prix_ideal: acq.prix_ideal, prix_max: acq.prix_max, intention_score: acq.intention_score, statut_suivi: acq.statut_suivi })}

CR Manager de chaque visite :
${crManagers.map((cr, i) => `--- Visite ${i + 1} ---\n${cr.slice(0, 500)}`).join('\n\n') || 'Aucun CR disponible'}

Points forts récurrents appréciés :
${allPointsForts.join(', ') || 'non précisé'}

Freins récurrents :
${allFreins.join(', ') || 'aucun'}`;

  const groqRes = await groqFetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile',
      messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: sanitizeForPrompt(userContent, 6000) }],
      temperature: 0.3, max_tokens: 500,
    }),
  });
  if (!groqRes.ok) throw new Error('Groq profil: ' + (await groqRes.text()));
  const groqData = await groqRes.json();
  const profilResume = groqData.choices?.[0]?.message?.content?.trim() || '';

  // Embedding du profil
  const embedding = await generateEmbedding(profilResume);

  return { profil_resume: profilResume, embedding };
}

/**
 * Met à jour l'embedding d'un acquéreur en base
 * @param {string} acquereurId
 * @param {string|null} [agentId] — si fourni, scope les requêtes au tenant
 */
async function updateAcquereurEmbedding(acquereurId, agentId) {
  const { profil_resume, embedding } = await generateAcquereurProfile(acquereurId, agentId);
  const embeddingStr = `[${embedding.join(',')}]`;
  let upd = supabase.from('acquereurs').update({ profil_resume, profil_embedding: embeddingStr }).eq('id', acquereurId);
  if (agentId) upd = upd.eq('agent_id', agentId);
  await upd;
  console.log(`[EMBEDDING] ✓ Profil acquéreur ${acquereurId} mis à jour (${profil_resume.length} chars)`);
  return { profil_resume, embedding };
}

module.exports = { generateEmbedding, generateEmbeddingsBatch, generateAcquereurProfile, updateAcquereurEmbedding };
