/**
 * services/whatsapp-persist.js
 * Persistance en base après génération d'un CR via WhatsApp
 * Crée/met à jour : bien, acquéreur, job, dossier_ab, actions_suivi
 */

const { supabase } = require('../../shared/supabase');
const { callGroq, extractContent, MODEL_8B } = require('../../shared/groq-client');
const errorLogger = require('../../shared/error-logger');

/**
 * Persiste les données d'une visite WhatsApp en base
 * @param {Object} session - Session WhatsApp avec les infos collectées et le CR généré
 * @param {string} session.adresse - Adresse du bien
 * @param {string} session.nomAcquereur - Nom de l'acquéreur
 * @param {string} session.lastTranscription - Transcription du vocal
 * @param {string} session.lastCrVendeur - CR vendeur généré
 * @param {string} session.lastCrInterne - CR interne généré
 * @param {Object} session.structuredOutput - Output structuré Groq
 */
async function persistVisitData(session) {
  if (!supabase) {
    console.warn('[WA-PERSIST] Supabase non configuré, skip');
    return;
  }

  const { adresse, nomAcquereur, lastTranscription, lastCrVendeur, lastCrInterne, structuredOutput, forceBienId } = session;
  if (!adresse || !nomAcquereur) {
    console.warn('[WA-PERSIST] adresse ou nomAcquereur manquant, skip');
    return;
  }

  // 1. Résoudre le bien — fuzzy match ou création
  let bienId;
  if (forceBienId) {
    bienId = forceBienId;
    console.log(`[PERSIST] Bien forcé par l'agent: ${bienId}`);
  } else {
    const resolved = await resolveBien(adresse);
    if (resolved.needsSelection) {
      console.log(`[PERSIST] Sélection bien nécessaire — ${resolved.candidats.length} candidats`);
      return { needsBienSelection: true, candidats: resolved.candidats };
    }
    bienId = resolved.bienId;
  }
  if (!bienId) return;

  // 2. Upsert acquéreur
  const acqId = await upsertAcquereur(nomAcquereur, structuredOutput);
  if (!acqId) return;

  // 3. Créer le job
  const jobId = await createJob(bienId, acqId, lastTranscription, lastCrVendeur, lastCrInterne, structuredOutput);
  if (!jobId) return;

  // 4. Upsert dossier AB
  const dossierAbId = await upsertDossierAB(acqId, bienId, jobId, structuredOutput);

  // 5. Créer actions de relance
  await createActions(acqId, bienId, jobId);

  // 6. Créer événement timeline
  if (dossierAbId) {
    const { error: tlErr } = await supabase.from('timeline_events').insert({
      dossier_ab_id: dossierAbId, acquereur_id: acqId, bien_id: bienId, job_id: jobId,
      type_event: 'visite', type: 'visite', date_event: new Date().toISOString(),
      note: `Visite de ${nomAcquereur} au ${adresse}`, source: 'whatsapp_cr',
    });
    if (tlErr) console.error('[WA-PERSIST] ✗ Timeline event fail:', tlErr.message);
    else console.log('[WA-PERSIST] Timeline event créé');
  }

  console.log(`[WA-PERSIST] ✅ Persistance complète : job=${jobId}, acq=${acqId}, bien=${bienId}, dossier=${dossierAbId}`);
  return { jobId, acqId, bienId, dossierAbId };
}

/**
 * Résout le bien via fuzzy match Groq — évite doublons sur erreurs de transcription
 * Retourne { bienId } ou { needsSelection: true, candidats } ou { bienId: null }
 */
async function resolveBien(adresse) {
  const adr = adresse.trim();
  const numero = adr.match(/^(\d+)/)?.[1];

  // Match exact d'abord (case-insensitive)
  const { data: exact } = await supabase.from('biens').select('id').ilike('adresse', adr).maybeSingle();
  if (exact) { console.log(`[PERSIST] Bien match exact: ${exact.id}`); return { bienId: exact.id }; }

  // Pas de numéro → création directe
  if (!numero) return { bienId: await createBien(adr) };

  // Chercher candidats par numéro de rue
  const { data: candidats } = await supabase.from('biens').select('id, adresse, titre').ilike('adresse', `${numero}%`).limit(8);
  if (!candidats || candidats.length === 0) return { bienId: await createBien(adr) };

  // Groq 8b pour évaluer le match
  const listeStr = candidats.map(b => `- ID ${b.id}: ${b.adresse}`).join('\n');
  const prompt = `Voici l'adresse extraite d'un vocal : "${adr}"
Voici les biens existants en base :
${listeStr}

Est-ce que l'adresse extraite correspond à un bien existant ?
Réponds UNIQUEMENT en JSON : { "match_id": <id ou null>, "confidence": 0.0-1.0 }
Tiens compte des erreurs de transcription vocale (Exelmans → Excellent, Spontini → Spontinie, etc.)`;

  try {
    const data = await callGroq(
      [{ role: 'user', content: prompt }],
      { model: MODEL_8B, temperature: 0.1, max_tokens: 150, json: true, module: 'persist-fuzzy' },
    );
    const parsed = JSON.parse(extractContent(data) || '{}');
    const conf = typeof parsed.confidence === 'number' ? parsed.confidence : 0;
    console.log(`[PERSIST] Fuzzy match: candidats=${candidats.length}, match_id=${parsed.match_id}, confidence=${conf}`);

    if (parsed.match_id && conf > 0.7) {
      const hit = candidats.find(c => String(c.id) === String(parsed.match_id));
      if (hit) { console.log(`[PERSIST] Bien existant matché: ${hit.id} (${hit.adresse})`); return { bienId: hit.id }; }
    }

    // Confidence ambiguë et 2+ candidats → demander à l'agent
    if (candidats.length >= 2 && conf >= 0.5 && conf <= 0.8) {
      return { needsSelection: true, candidats: candidats.slice(0, 4) };
    }
  } catch (err) {
    console.warn('[PERSIST] Fuzzy match fail:', err.message);
  }

  // Pas de match fiable → créer
  return { bienId: await createBien(adr) };
}

async function createBien(adresse) {
  const { data: inserted, error } = await supabase.from('biens').upsert({ adresse }, { onConflict: 'adresse' }).select('id').single();
  if (error) { errorLogger.log('[PERSIST]', error instanceof Error ? error : new Error(String(error.message || error))); console.error('[PERSIST] ✗ Insert bien:', error.message); return null; }
  console.log(`[PERSIST] Nouveau bien créé: ${inserted.id} (${adresse})`);
  return inserted.id;
}

/**
 * Upsert bien par adresse (UNIQUE) — legacy, kept for compat
 */
async function upsertBien(adresse) {
  try {
    const { data: existing } = await supabase
      .from('biens').select('id').ilike('adresse', adresse.trim()).maybeSingle();

    if (existing) return existing.id;

    const { data: inserted, error } = await supabase
      .from('biens').insert({ adresse: adresse.trim() }).select('id').single();

    if (error) { errorLogger.log('[WA-PERSIST]', error instanceof Error ? error : new Error(String(error.message || error))); console.error('[WA-PERSIST] ✗ Insert bien:', error.message); return null; }
    console.log('[WA-PERSIST] Bien créé:', inserted.id);
    return inserted.id;
  } catch (err) {
    errorLogger.log('[WA-PERSIST]', err instanceof Error ? err : new Error(String(err)));
    console.error('[WA-PERSIST] ✗ upsertBien:', err.message);
    return null;
  }
}

/**
 * Upsert acquéreur par nom
 */
async function upsertAcquereur(nom, structuredOutput) {
  try {
    const nomNormalise = nom.trim().replace(/\s+/g, ' ');
    const { data: existing } = await supabase
      .from('acquereurs').select('id, nombre_visites').ilike('nom', nomNormalise).limit(1);

    const analyse = structuredOutput?.analyse_decision || {};
    const intentionScore = (typeof analyse.intention_score === 'number' && analyse.intention_score >= 0 && analyse.intention_score <= 10)
      ? analyse.intention_score : 5;

    if (existing && existing.length > 0) {
      const acq = existing[0];
      const { error } = await supabase.from('acquereurs').update({
        nombre_visites: (acq.nombre_visites || 1) + 1,
        intention_score: intentionScore,
        updated_at: new Date().toISOString(),
      }).eq('id', acq.id);

      if (error) { errorLogger.log('[WA-PERSIST]', error instanceof Error ? error : new Error(String(error.message || error))); console.error('[WA-PERSIST] ✗ Update acquéreur:', error.message); return null; }
      console.log('[WA-PERSIST] Acquéreur mis à jour:', acq.id);
      return acq.id;
    }

    const { data: inserted, error } = await supabase.from('acquereurs').insert({
      nom: nomNormalise,
      nombre_visites: 1,
      intention_score: intentionScore,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).select('id').single();

    if (error) { errorLogger.log('[WA-PERSIST]', error instanceof Error ? error : new Error(String(error.message || error))); console.error('[WA-PERSIST] ✗ Insert acquéreur:', error.message); return null; }
    console.log('[WA-PERSIST] Acquéreur créé:', inserted.id);
    return inserted.id;
  } catch (err) {
    errorLogger.log('[WA-PERSIST]', err instanceof Error ? err : new Error(String(err)));
    console.error('[WA-PERSIST] ✗ upsertAcquereur:', err.message);
    return null;
  }
}

/**
 * Créer un job DONE
 */
async function createJob(bienId, acqId, transcript, crVendeur, crInterne, structuredOutput) {
  try {
    const { data: job, error } = await supabase.from('jobs').insert({
      status: 'DONE',
      bien_id: bienId,
      acquereur_id: acqId,
      transcript_clean: transcript,
      output_vendor: crVendeur,
      output_internal: crInterne,
      structured_output: structuredOutput || null,
      created_at: new Date().toISOString(),
    }).select('id').single();

    if (error) { errorLogger.log('[WA-PERSIST]', error instanceof Error ? error : new Error(String(error.message || error))); console.error('[WA-PERSIST] ✗ Insert job:', error.message); return null; }
    console.log('[WA-PERSIST] Job créé:', job.id);
    return job.id;
  } catch (err) {
    errorLogger.log('[WA-PERSIST]', err instanceof Error ? err : new Error(String(err)));
    console.error('[WA-PERSIST] ✗ createJob:', err.message);
    return null;
  }
}

/**
 * Upsert dossier AB (acquéreur × bien)
 */
async function upsertDossierAB(acqId, bienId, jobId, structuredOutput) {
  try {
    const { data: existing } = await supabase
      .from('dossiers_ab').select('id, nb_visites')
      .eq('acquereur_id', acqId).eq('bien_id', bienId).maybeSingle();

    const analyse = structuredOutput?.analyse_decision || {};
    const score = analyse.intention_score ?? 5;
    const statut = score >= 8 ? 'Chaud' : score >= 5 ? 'Tiede' : 'Froid';

    if (existing) {
      const { error } = await supabase.from('dossiers_ab').update({
        dernier_job_id: jobId,
        nb_visites: (existing.nb_visites || 1) + 1,
        date_derniere_visite: new Date().toISOString(),
        intention_score: score,
        statut,
      }).eq('id', existing.id);

      if (error) { errorLogger.log('[WA-PERSIST]', error instanceof Error ? error : new Error(String(error.message || error))); console.error('[WA-PERSIST] ✗ Update dossier AB:', error.message); }
      else console.log('[WA-PERSIST] Dossier AB mis à jour:', existing.id);
      return existing.id;
    } else {
      const { data: inserted, error } = await supabase.from('dossiers_ab').upsert({
        acquereur_id: acqId,
        bien_id: bienId,
        dernier_job_id: jobId,
        nb_visites: 1,
        date_derniere_visite: new Date().toISOString(),
        intention_score: score,
        statut,
      }, { onConflict: 'acquereur_id,bien_id' }).select('id').single();

      if (error) { errorLogger.log('[WA-PERSIST]', error instanceof Error ? error : new Error(String(error.message || error))); console.error('[WA-PERSIST] ✗ Upsert dossier AB:', error.message); return null; }
      console.log('[WA-PERSIST] Dossier AB créé:', inserted.id);
      return inserted.id;
    }
  } catch (err) {
    errorLogger.log('[WA-PERSIST]', err instanceof Error ? err : new Error(String(err)));
    console.error('[WA-PERSIST] ✗ upsertDossierAB:', err.message);
    return null;
  }
}

/**
 * Créer les actions de relance (J+2 relance + J+7 CR vendeur)
 */
async function createActions(acqId, bienId, jobId) {
  try {
    const now = new Date();
    const j2 = new Date(now);
    j2.setDate(j2.getDate() + 2);
    const j7 = new Date(now);
    j7.setDate(j7.getDate() + 7);

    const actions = [
      {
        acquereur_id: acqId,
        bien_id: bienId,
        job_id: jobId,
        type: 'relance',
        type_action: 'relance',
        statut: 'a_faire',
        date_prevue: j2.toISOString(),
        note: 'Relance post-visite',
        delai: 'J+2',
      },
      {
        acquereur_id: acqId,
        bien_id: bienId,
        job_id: jobId,
        type: 'relance',
        type_action: 'cr_vendeur',
        statut: 'a_faire',
        date_prevue: j7.toISOString(),
        note: 'CR vendeur J+7',
        delai: 'J+7',
      },
    ];

    const { error } = await supabase.from('actions_suivi').insert(actions);
    if (error) { errorLogger.log('[WA-PERSIST]', error instanceof Error ? error : new Error(String(error.message || error))); console.error('[WA-PERSIST] ✗ Insert actions:', error.message); }
    else console.log('[WA-PERSIST] 2 actions créées (J+2 relance + J+7 CR vendeur)');
  } catch (err) {
    errorLogger.log('[WA-PERSIST]', err instanceof Error ? err : new Error(String(err)));
    console.error('[WA-PERSIST] ✗ createActions:', err.message);
  }
}

module.exports = { persistVisitData };
