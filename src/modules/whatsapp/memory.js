/** Mémoire persistante agent — le bot se souvient de tout */

const { supabase } = require('../../shared/supabase');
const { callGroq, extractContent, MODEL_8B } = require('../../shared/groq-client');

const MAX_MEMORIES = 50;

const EXTRACT_PROMPT = `Analyse cette conversation. Extrais les infos NOUVELLES et mémorisables sur l'agent (pas sur les acquéreurs/clients).

Catégories : perso (vie perso), preference (style CR, habitudes), pro (objectifs, style travail), contexte, tache
Importance : 1 (faible) à 5 (critique)

NE MÉMORISE PAS : données clients/acquéreurs, scores, budgets, formules de politesse, questions posées.

Réponds UNIQUEMENT en JSON array :
[{"categorie": "perso", "contenu": "a 2 enfants : Julie 5 ans, Maxime 8 ans", "importance": 4}]

Si rien de nouveau → []`;

/**
 * Charge les mémoires d'un agent et retourne un string formaté pour le prompt.
 */
async function loadMemory(agentPhone) {
  if (!supabase || !agentPhone) return '';
  try {
    const { data, error } = await supabase
      .from('agent_memory')
      .select('categorie, contenu')
      .eq('agent_phone', agentPhone)
      .order('importance', { ascending: false })
      .order('updated_at', { ascending: false })
      .limit(MAX_MEMORIES);

    if (error) { console.warn('[MEMORY] loadMemory error:', error.message); return ''; }
    if (!data?.length) { console.log('[MEMORY] loadMemory: 0 mémoires pour', agentPhone); return ''; }
    console.log(`[MEMORY] loadMemory: ${data.length} mémoires chargées`);

    const lines = data.map(m => `- [${m.categorie}] ${m.contenu}`);
    return `CE QUE TU SAIS SUR CET AGENT :\n${lines.join('\n')}\n\nUtilise ces infos naturellement. Tu le SAIS, c'est tout.`;
  } catch (err) {
    console.warn('[MEMORY] loadMemory fail:', err.message);
    return '';
  }
}

/**
 * Extrait et sauvegarde les nouvelles mémoires depuis une conversation.
 * Appelle Groq 70b — à exécuter en async sans bloquer la réponse.
 */
async function extractAndSaveMemory(agentPhone, conversation) {
  if (!supabase || !agentPhone || !conversation) return;
  try {
    const data = await callGroq(
      [
        { role: 'system', content: EXTRACT_PROMPT },
        { role: 'user', content: conversation.slice(0, 3000) },
      ],
      { model: MODEL_8B, temperature: 0.1, max_tokens: 400, json: true, module: 'memory' },
    );
    const raw = extractContent(data);
    console.log(`[MEMORY] extraction raw: ${(raw || '').slice(0, 200)}`);
    if (!raw) return;

    let items;
    try { items = JSON.parse(raw.replace(/```json|```/g, '').trim()); }
    catch (_) { console.warn('[MEMORY] JSON parse failed:', raw.slice(0, 100)); return; }
    if (!Array.isArray(items) || items.length === 0) { console.log('[MEMORY] rien à mémoriser'); return; }

    let saved = 0;
    for (const item of items.slice(0, 5)) {
      if (!item.categorie || !item.contenu) continue;
      // Dedup : vérifier si un contenu similaire existe déjà
      const { data: existing } = await supabase.from('agent_memory').select('id')
        .eq('agent_phone', agentPhone).ilike('contenu', `%${item.contenu.slice(0, 30)}%`).limit(1);
      if (existing?.length) continue;
      const importance = Math.max(1, Math.min(5, Math.round(Number(item.importance) || 3)));
      const { error } = await supabase.from('agent_memory').insert({
        agent_phone: agentPhone, categorie: item.categorie, contenu: item.contenu, importance,
      });
      if (error) console.warn('[MEMORY] insert error:', error.message);
      else { saved++; console.log(`[MEMORY] saved: ${item.contenu.slice(0, 60)}`); }
    }
    if (saved) console.log(`[MEMORY] ${saved} mémoires sauvegardées`);

    // Pruning si > MAX_MEMORIES
    const { count } = await supabase.from('agent_memory').select('*', { count: 'exact', head: true }).eq('agent_phone', agentPhone);
    if ((count ?? 0) > MAX_MEMORIES) {
      const { data: old } = await supabase.from('agent_memory').select('id').eq('agent_phone', agentPhone)
        .order('importance', { ascending: true }).order('created_at', { ascending: true }).limit((count ?? 0) - MAX_MEMORIES);
      if (old?.length) { await supabase.from('agent_memory').delete().in('id', old.map(r => r.id)); console.log(`[MEMORY] pruned ${old.length}`); }
    }
  } catch (err) {
    console.warn('[MEMORY] extraction failed:', err.message);
  }
}

module.exports = { loadMemory, extractAndSaveMemory };
