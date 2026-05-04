/** Pipeline relance IA enrichie (Groq × 2 + Tavily) */

const { supabase } = require('../../shared/supabase');
const { withRetry } = require('../../shared/retry');
const { callGroq: callGroqWithFallback, extractContent, MODEL_8B } = require('../../shared/groq-client');

function sanitizeForPrompt(str, maxLen) {
  if (!str) return '';
  return String(str)
    .slice(0, maxLen || 10000)
    .replace(/ignore\s+(tes|les|previous|all|above)\s+instruction/gi, '[...]' )
    .replace(/système\s*:/gi, 'système :')
    .replace(/system\s*:/gi, '[système]')
    .replace(/<\|.*?\|>/g, '')
    .replace(/\[INST\]|\[\/INST\]/g, '')
    .replace(/<<SYS>>|<\/SYS>/g, '')
    .trim();
}

function groqFetch(url, options, timeoutMs) {
  timeoutMs = timeoutMs || 120000;
  var ctrl = new AbortController();
  var timer = setTimeout(function() { ctrl.abort(); }, timeoutMs);
  var signal = ctrl.signal;
  if (options.signal) {
    var callerSignal = options.signal;
    callerSignal.addEventListener('abort', function() { ctrl.abort(); });
  }
  return fetch(url, Object.assign({}, options, { signal: signal }))
    .finally(function() { clearTimeout(timer); });
}

/**
 * Helper : trouver dossier par acquereur_id + bien_id
 */
function formatWhatsAppLink(telephone, texteRelance) {
  if (!telephone || !texteRelance) return null;
  let num = String(telephone).replace(/[\s.\-()]/g, '');
  if (num.startsWith('+33')) num = '33' + num.slice(3);
  else if (num.startsWith('0')) num = '33' + num.slice(1);
  if (!/^\d{10,15}$/.test(num)) return null;
  const text = texteRelance.slice(0, 1000);
  return `https://wa.me/${num}?text=${encodeURIComponent(text)}`;
}

async function findDossierByAcqBien(acqId, bienId, agentId) {
  if (!supabase) return null;
  let q = supabase.from('dossiers_ab').select('id, acquereur_id, bien_id, dernier_job_id, agent_id, statut, intention_score').eq('acquereur_id', acqId).eq('bien_id', bienId);
  if (agentId) q = q.eq('agent_id', agentId);
  const { data } = await q.maybeSingle();
  return data || null;
}

/** Génère une relance IA enrichie pour un dossier acquéreur × bien */
async function genererRelance(acqId, bienId, options = {}) {
  const { agentId, instructions } = options;

  if (!process.env.GROQ_API_KEY) throw new Error('Groq non configuré.');

  // ---- ÉTAPE 1 : Collecter le contexte complet du dossier ----

  // Acquéreur
  let acqQ = supabase
    .from('acquereurs')
    .select('nom, telephone, type_acheteur, intention_score, statut_suivi, profil_social, prix_ideal, prix_max, points_forts, dealbreakers, objections, action_suggeree')
    .eq('id', acqId);
  if (agentId) acqQ = acqQ.eq('agent_id', agentId);
  const { data: acq, error: acqErr } = await acqQ.maybeSingle();
  if (acqErr || !acq) throw new Error('Acquéreur introuvable.');

  // Bien
  let bienQ = supabase.from('biens')
    .select('adresse, prix, surface, nb_pieces, description, nb_chambres, dpe, etage, nb_etages_immeuble, ascenseur, parking, balcon, terrasse, cave, exposition, charges_copro, annee_construction, type_bien, statut_mandat, url')
    .eq('id', bienId);
  if (agentId) bienQ = bienQ.eq('agent_id', agentId);
  const { data: bien } = await bienQ.maybeSingle();

  // Dossier + dernier job (colonnes nb_visites/dernier_job_id peuvent être absentes)
  let dossier = null;
  try {
    let dQ = supabase
      .from('dossiers_ab')
      .select('dernier_job_id, date_derniere_visite, nb_visites')
      .eq('acquereur_id', acqId)
      .eq('bien_id', bienId);
    if (agentId) dQ = dQ.eq('agent_id', agentId);
    const { data: d, error: dErr } = await dQ.maybeSingle();
    if (!dErr) dossier = d;
  } catch (dFallback) {
    // colonnes manquantes — on continue sans dossier
    console.warn('[relance] dossiers_ab select fallback:', dFallback.message);
  }

  let structured_output = {};
  let dictee_bullets = null;
  if (dossier?.dernier_job_id) {
    let jobQ = supabase
      .from('jobs')
      .select('structured_output, input_meta_json, output_internal')
      .eq('id', dossier.dernier_job_id);
    if (agentId) jobQ = jobQ.eq('agent_id', agentId);
    const { data: job } = await jobQ.maybeSingle();
    structured_output = job?.structured_output || {};
    dictee_bullets = job?.structured_output?.dictee_bullets ||
                     job?.structured_output?.bullets ||
                     null;
    var agentSignature = job?.input_meta_json?.agent_signature || job?.input_meta_json?.signature_agent || null;
    var ressentiAgent = job?.input_meta_json?.ressenti_agent || null;
    var notesInternes = job?.output_internal || null;
  }

  // Derniers events timeline
  let dernieresEtapes = [];
  const dossierRow = await findDossierByAcqBien(acqId, bienId, agentId);
  if (dossierRow) {
    const dId = dossierRow.id || dossierRow.dossier_id;
    let evQ = supabase
      .from('timeline_events')
      .select('type_event, type, note, date_event, created_at')
      .eq('dossier_ab_id', dId)
      .order('date_event', { ascending: false })
      .limit(3);
    if (agentId) evQ = evQ.eq('agent_id', agentId);
    const { data: events } = await evQ;
    dernieresEtapes = events || [];
  }
  const derniereEtape = dernieresEtapes[0] || null;

  // ---- ÉTAPE 2 : Premier appel Groq — identifier les recherches utiles ----

  const callGroq = async (messages, opts = {}) => {
    return withRetry(() => callGroqWithFallback(messages, {
      model: opts.model || undefined,
      temperature: opts.temperature ?? 0.5,
      max_tokens: opts.max_tokens || 600,
      json: opts.json || false,
      module: 'relance',
    }));
  };

  const formatListe = (arr) => (Array.isArray(arr) ? arr : [])
    .map(o => typeof o === 'string' ? o : o?.verbatim || JSON.stringify(o))
    .filter(Boolean);

  const systemPromptPlan = `Tu es un stratège commercial immobilier. Ton rôle est d'analyser un dossier acquéreur et de planifier une relance efficace.

ÉTAPE 1 — Identifier le FREIN PRINCIPAL
Analyse les freins, dealbreakers et objections. Identifie LE frein #1 qui bloque la décision. C'est autour de ce frein que toute la relance sera construite.

ÉTAPE 2 — Déterminer le MODE de relance selon le score
- Score 8-10 (coup de cœur) : MODE = lever_frein. Le client adore le bien, il faut débloquer ce qui le retient.
- Score 5-7 (intéressé) : MODE = lever_frein OU pivoter. Si le frein est levable (parking, financement, travaux) → lever_frein. Si le frein est structurel (trop petit, mauvais quartier, pas de coup de cœur) → pivoter.
- Score 2-4 (pas convaincu) : MODE = pivoter. Ne PAS insister sur ce bien. Relance douce orientée "je connais mieux vos goûts maintenant".
- Score 0-1 (perdu) : MODE = porte_ouverte. Relance ultra légère ou pas de relance.

ÉTAPE 3 — Planifier les recherches Tavily
Génère des requêtes qui apportent des DONNÉES CONCRÈTES pour LEVER le frein (si mode = lever_frein) :
- Frein = financement → chercher "taux immobilier actuel 2026 France"
- Frein = travaux → chercher "coût rénovation [type] au m2 Paris 2026"
- Frein = parking → chercher "parking location mensuelle [quartier]"
- Frein = prix trop élevé → chercher "prix m2 [quartier] 2026"
- Frein = école/enfants → chercher "écoles primaires [quartier]"
- Frein = rendement (investisseur) → chercher "loyer moyen [type bien] [quartier] 2026"
Si mode = pivoter ou porte_ouverte → requetes: [] (pas de recherche)
NE CHERCHE PAS de données génériques sauf si directement lié au frein. Maximum 3 requêtes.

Réponds UNIQUEMENT en JSON valide :
{
  "frein_principal": "string — le frein #1 identifié, ou null si aucun",
  "frein_source": "dictee_bullets|points_faibles|objections|dealbreakers",
  "mode": "lever_frein|pivoter|porte_ouverte",
  "strategie": "string — comment la relance va adresser la situation",
  "requetes": [
    { "id": "string", "query": "string", "pourquoi": "string — en quoi ça lève le frein" }
  ],
  "contexte_relance": {
    "ton": "urgent|chaleureux|doux",
    "objectif": "string — ce que la relance doit obtenir concrètement",
    "angle_principal": "string — centré sur le frein ou le pivot, pas les points forts"
  }
}`;

  const bulletsContext = dictee_bullets && dictee_bullets.length ? `\nNOTES DE VISITE :\n${dictee_bullets.join('\n')}` : '';
  const equipements = [
    bien?.ascenseur ? '✓ Ascenseur' : '✗ Pas d\'ascenseur',
    bien?.parking ? '✓ Parking' : '✗ Pas de parking',
    bien?.balcon ? '✓ Balcon' : '',
    bien?.terrasse ? '✓ Terrasse' : '',
    bien?.cave ? '✓ Cave' : '',
  ].filter(Boolean).join(' · ');
  const blocBien = [
    `BIEN VISITÉ : ${bien?.adresse || bienId}`,
    `Type : ${bien?.type_bien ?? 'non renseigné'}`,
    `Prix : ${bien?.prix ?? '?'}€ · ${bien?.surface ?? '?'}m² · ${bien?.nb_pieces ?? '?'} pièces · ${bien?.nb_chambres ?? '?'} chambres`,
    `Étage : ${bien?.etage ?? '?'}/${bien?.nb_etages_immeuble ?? '?'}`,
    `DPE : ${bien?.dpe ?? 'non renseigné'}`,
    `Équipements : ${equipements}`,
    `Exposition : ${bien?.exposition ?? 'non renseignée'}`,
    `Charges copro : ${bien?.charges_copro != null ? bien.charges_copro + '€/mois' : 'non renseignées'}`,
    bien?.statut_mandat ? `Mandat : ${bien.statut_mandat}` : null,
    bien?.description ? `Description : ${bien.description.slice(0, 300)}` : null,
  ].filter(Boolean).join('\n');
  const ressentiLabel = { coup_de_coeur: 'Coup de cœur', interesse: 'Intéressé', pas_convaincu: 'Pas convaincu', perdu: 'Perdu' };
  const ressentiLine = ressentiAgent ? `\nRessenti agent : ${ressentiLabel[ressentiAgent] || ressentiAgent}` : '';

  const userPromptPlan = `Voici le dossier complet :

ACQUÉREUR : ${acq.nom}
Type : ${acq.type_acheteur || 'non précisé'}
Score intention : ${acq.intention_score}/10${ressentiLine}
Profil : ${JSON.stringify(acq.profil_social || {})}
Budget : ${acq.prix_ideal ? acq.prix_ideal + '€ idéal · ' : ''}${acq.prix_max ? acq.prix_max + '€ max' : 'non précisé'}

CE QUI LUI A PLU :
${formatListe(acq.points_forts).join(', ') || 'non précisé'}

FREINS / DEALBREAKERS :
${formatListe(acq.dealbreakers).map(d => `- ${d}`).join('\n') || 'aucun'}

OBJECTIONS :
${formatListe(acq.objections).map(o => `- ${o}`).join('\n') || 'aucune'}

${blocBien}
${notesInternes ? `\n--- NOTES INTERNES AGENT ---\n${notesInternes}\n` : ''}${bulletsContext}
STADE DOSSIER : ${derniereEtape?.type_event || derniereEtape?.type || 'première relance post-visite'}
DERNIÈRES ÉTAPES : ${dernieresEtapes.map(e => e.type_event || e.type || e.note || '?').join(' → ') || 'aucune'}`;

  const profilVide = !acq.type_acheteur &&
                     (!acq.profil_social || Object.keys(acq.profil_social).length === 0) &&
                     (!acq.points_forts || acq.points_forts.length === 0);
  if (profilVide && !dictee_bullets) console.warn('[relance] profil vide ET pas de bullets — relance générique');
  if (profilVide && dictee_bullets) console.log('[relance] profil vide → fallback sur dictee_bullets');

  let plan = { frein_principal: '', mode: 'lever_frein', strategie: '', requetes: [], contexte_relance: { ton: 'chaleureux', objectif: '', angle_principal: '' } };
  try {
    const planRes = await callGroq(
      [{ role: 'system', content: systemPromptPlan }, { role: 'user', content: userPromptPlan }],
      { model: 'llama-3.1-8b-instant', temperature: 0.3, max_tokens: 600, json: true }
    );
    const parsed = JSON.parse(planRes.choices[0].message.content);
    if (parsed.frein_principal) plan.frein_principal = parsed.frein_principal;
    if (parsed.frein_source) plan.frein_source = parsed.frein_source;
    if (parsed.mode) plan.mode = parsed.mode;
    if (parsed.strategie) plan.strategie = parsed.strategie;
    if (parsed.requetes) plan.requetes = parsed.requetes.slice(0, 3);
    if (parsed.contexte_relance) plan.contexte_relance = { ...plan.contexte_relance, ...parsed.contexte_relance };
    if (!plan.frein_principal) console.warn('[relance] ⚠️ no_frein_detected — fallback relance classique');
    console.log(`[relance] plan OK — mode=${plan.mode}, frein="${plan.frein_principal}", source=${plan.frein_source || '?'}, ${plan.requetes.length} recherche(s)`);
  } catch (e) {
    console.warn('[relance] premier appel Groq (plan) échoué, fallback sans recherches:', e.message);
  }

  // ---- ÉTAPE 3 : Recherches Tavily en parallèle ----

  const donneesWeb = {};
  if (plan.requetes.length > 0 && process.env.TAVILY_API_KEY) {
    const { tavily } = require('@tavily/core');
    const tavilyClient = tavily({ apiKey: process.env.TAVILY_API_KEY });
    await Promise.all(
      plan.requetes.map(async (r) => {
        try {
          const result = await Promise.race([
            tavilyClient.search(r.query, { max_results: 3, search_depth: 'basic' }),
            new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
          ]);
          donneesWeb[r.id] = {
            pourquoi: r.pourquoi,
            contenu: (result.results || []).map(x => x.content).join(' ').slice(0, 600),
          };
          try { require('../../shared/api-tracker').track('tavily', {}); } catch (_) {}
          console.log(`[relance] recherche '${r.id}' OK`);
        } catch (e) {
          console.warn(`[relance] recherche '${r.id}' échouée: ${e.message}`);
        }
      })
    );
  } else if (!process.env.TAVILY_API_KEY) {
    console.log('[relance] Tavily non configuré — relance sans données web');
  }

  // ---- ÉTAPE 3b : Matchmaker si mode pivoter ----
  let biensAlternatifs = '';
  if (plan.mode === 'pivoter' && supabase) {
    try {
      const { updateAcquereurEmbedding } = require('./embedding');
      let embQ = supabase.from('acquereurs').select('profil_embedding').eq('id', acqId);
      if (agentId) embQ = embQ.eq('agent_id', agentId);
      const { data: acqEmb } = await embQ.single();
      let emb = acqEmb?.profil_embedding;
      if (!emb) { const r = await updateAcquereurEmbedding(acqId, agentId); emb = `[${r.embedding.join(',')}]`; }
      const { data: matchs } = await supabase.rpc('match_biens_externes', { query_embedding: emb, match_count: 5 });
      const top3 = (matchs || []).filter(b => !b.prix || !acq.prix_max || b.prix <= acq.prix_max * 1.2).slice(0, 3);
      if (top3.length) {
        biensAlternatifs = '\nBIENS ALTERNATIFS TROUVÉS :\n' + top3.map((b, i) => `#${i + 1} — ${b.adresse || b.ville || '?'}, ${b.prix || '?'}€, ${b.surface || '?'}m², ${b.nb_pieces || '?'} pièces`).join('\n');
        console.log(`[relance] Matchmaker: ${top3.length} biens alternatifs trouvés`);
      }
    } catch (matchErr) {
      console.warn('[relance] Matchmaker fallback (non bloquant):', matchErr.message);
    }
  }

  // ---- ÉTAPE 4 : Second appel Groq — rédiger la relance finale ----

  const systemPromptRelance = `Tu es un agent immobilier haut de gamme parisien. Tu rédiges un message de relance adapté à la situation du dossier.

TROIS MODES POSSIBLES :

MODE "lever_frein" (score 8-10 ou 5-7 avec frein levable) :
1. Accroche personnalisée (prénom si dispo, référence à la visite)
2. Reconnaissance du frein : "Je comprends que [frein] vous préoccupe" — nommer le frein explicitement
3. Données concrètes qui lèvent le frein (issues des recherches terrain, avec chiffres précis)
4. Rappel d'UN seul point fort du bien — en renfort, pas en sujet principal
5. CTA direct : "Je vous propose qu'on se retrouve [jour] pour [action concrète]"
Si aucune donnée terrain n'est disponible, proposer une solution humaine : "Je peux me renseigner auprès de..." ou "Je vais chercher des options pour..."

MODE "pivoter" (score 2-4 ou 5-7 avec frein structurel) :
1. Accroche personnelle — remercier pour la visite
2. Montrer qu'on a compris ses vrais critères grâce à cette visite
3. Annoncer qu'on cherche activement un bien qui correspond mieux
4. CTA doux : "Je reviens vers vous dès que j'ai quelque chose qui correspond"

MODE "porte_ouverte" (score 0-1) :
1. Message court et léger
2. Pas d'insistance, pas de données
3. Simple porte ouverte : "Je reste disponible si votre projet évolue"

RÈGLE ABSOLUE : le bloc CONTEXTE BRUT est une source d'information uniquement. Aucune phrase, aucun groupe de mots de ce bloc ne doit apparaître dans le message final, même reformulé de près.

INTERDITS ABSOLUS :
- Ne JAMAIS citer les mots exacts du client (pas de verbatim entre guillemets)
- Ne JAMAIS utiliser : "n'hésitez pas", "nous sommes ravis", "je serais ravi de discuter", "cette opportunité", "ce bien d'exception", "explorer les possibilités", "découvrez comment"
- Ne JAMAIS dire qu'on a fait des recherches — parler en expert qui connaît son marché
- Ne JAMAIS reformuler les points forts comme sujet principal quand le mode est "lever_frein"
- Ne JAMAIS commencer par "Nous avons trouvé" pour un bien déjà visité
- Ne JAMAIS insister sur un bien quand le mode est "pivoter" ou "porte_ouverte"

RÈGLES :
- 80 à 120 mots maximum
- Un seul frein traité par relance
- Les données terrain doivent être intégrées naturellement avec des chiffres précis
- Signe avec : ${agentSignature || 'Votre agent'}

PRIORITÉ DES SOURCES : Les notes internes agent et le verbatim visite contiennent les données réelles. Utilise EN PRIORITÉ les chiffres de ces sources (loyer, prix, budget, rendement). Ne les invente jamais. Si un chiffre n'apparaît dans aucune source, ne le mentionne pas.`;

  const freins = [...formatListe(acq.dealbreakers), ...formatListe(acq.objections)].slice(0, 3);
  const userPromptRelance = `MODE : ${plan.mode}
FREIN PRINCIPAL À TRAITER : ${plan.frein_principal || 'aucun identifié'}
STRATÉGIE : ${plan.strategie || ''}

PROFIL : ${acq.nom} · ${acq.type_acheteur || ''} · ${acq.profil_social?.composition_familiale || ''}${acq.profil_social?.nb_enfants ? ' · ' + acq.profil_social.nb_enfants + ' enfant(s)' : ''}
Budget : ${acq.prix_max ? acq.prix_max + '€ max' : 'non précisé'}
Score : ${acq.intention_score}/10

${blocBien}

CE QUI LUI A PLU : ${formatListe(acq.points_forts).join(', ') || 'non précisé'}

${freins.length ? `FREINS :\n${freins.map(o => '- ' + o).join('\n')}` : ''}

OBJECTIF : ${plan.contexte_relance.objectif || ''}
ANGLE : ${plan.contexte_relance.angle_principal || ''}
TON : ${plan.contexte_relance.ton || 'chaleureux'}
${biensAlternatifs}
${biensAlternatifs ? `Si le mode est PIVOTER et des biens alternatifs sont listés, mentionne que tu as identifié des biens qui pourraient mieux correspondre. Cite 1-2 caractéristiques concrètes du meilleur match (surface, quartier, prix). Ne donne pas l'adresse exacte.` : ''}

${notesInternes ? `--- NOTES INTERNES AGENT ---\n${notesInternes}\n` : ''}
${dictee_bullets ? `CONTEXTE BRUT (ne pas reproduire, reformuler uniquement) :\n---\n${dictee_bullets.join('\n')}\n---` : ''}
${profilVide ? `IMPORTANT : Le profil acquéreur est vide. Déduis le profil et l'angle depuis le contexte brut ci-dessus.` : ''}

${Object.keys(donneesWeb).length > 0 ? `DONNÉES TERRAIN (à intégrer naturellement avec chiffres précis) :
${Object.entries(donneesWeb).map(([id, d]) => `[${id}] ${d.pourquoi}\n  ${d.contenu}`).join('\n\n')}` : ''}

${instructions ? `\nINSTRUCTIONS DE L'AGENT (priorité absolue) :\n${instructions}\n` : ''}
Rédige UNIQUEMENT le message final, sans commentaire.`;

  console.log('[relance] Prompt rédacteur:', { hasNotesInternes: !!notesInternes, hasBullets: !!dictee_bullets, profilVide, userPromptLength: userPromptRelance.length });
  const relanceRes = await callGroq(
    [{ role: 'system', content: systemPromptRelance }, { role: 'user', content: userPromptRelance }],
    { temperature: 0.8, max_tokens: 400 }
  );
  const relance = relanceRes.choices[0].message.content.trim();

  // ---- ÉTAPE 5 : Retourner la réponse ----

  return {
    relance,
    recherches_effectuees: Object.keys(donneesWeb),
    recherches_prevues: (plan.requetes || []).map(r => ({ id: r.id, pourquoi: r.pourquoi })),
    ton: plan.contexte_relance.ton,
    angle: plan.contexte_relance.angle_principal,
    mode: plan.mode,
    frein_principal: plan.frein_principal,
    frein_source: plan.frein_source || null,
    lien_whatsapp: formatWhatsAppLink(acq?.telephone, relance),
  };
}

module.exports = {
  genererRelance,
  findDossierByAcqBien,
};
