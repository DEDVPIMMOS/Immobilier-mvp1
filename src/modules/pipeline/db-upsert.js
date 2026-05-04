/**
 * services/db-upsert.js
 * Upsert acquéreur, lier bien, rattacher contre-visite
 * Extrait depuis pipeline.js
 */

const { supabase } = require('../../shared/supabase');
const { calculateNextDate } = require('../../shared/date');
const { deriveStatutFromScore } = require('../scoring/score');

async function upsertAcquereurFromJob(jobId, structuredOutput, meta) {
  if (!supabase) return;
  const nomAcquereur = meta?.nom_acquereur || structuredOutput?.profil_social?.nom || structuredOutput?.profil_social?.nom_acquereur || null;
  if (!nomAcquereur) { console.error('❌ [UPSERT] nom_acquereur manquant'); return; }

  try {
    const { data: jobRow } = await supabase.from('jobs').select('agent_id, bien_id').eq('id', jobId).single();
    const agentId = jobRow?.agent_id || null;
    const bienId = jobRow?.bien_id || null;
    const nomNormalise = nomAcquereur.trim().replace(/\s+/g, ' ');
    let acqFind = supabase.from('acquereurs').select('id, nombre_visites, dealbreakers, points_forts, objections, priorites, points_vigilance, signaux_achat, questions_a_creuser').ilike('nom', nomNormalise);
    if (agentId) acqFind = acqFind.eq('agent_id', agentId);
    const { data: existing, error: findError } = await acqFind.limit(1);
    if (findError) { console.error('❌ [UPSERT] Erreur recherche:', findError); throw findError; }

    const acquereurExistant = existing && existing.length > 0 ? existing[0] : null;
    let acquereurId = null;
    const profil = structuredOutput?.profil_social || {};
    const contraintes = structuredOutput?.contraintes || {};
    const analyse = structuredOutput?.analyse_decision || {};
    const action = structuredOutput?.action_immediate || {};
    const intentionScoreVal = (typeof analyse?.intention_score === 'number' && analyse.intention_score >= 0 && analyse.intention_score <= 10) ? analyse.intention_score : 5;
    const statutSuivi = deriveStatutFromScore(intentionScoreVal);

    const acquereurData = {
      nom: nomNormalise,
      telephone: meta?.telephone_acquereur || null,
      type_acheteur: ['résidence principale','investisseur','premier_achat','rapprochement','agrandissement','divorce','retraite'].includes(profil.motif_achat) ? profil.motif_achat : null,
      situation_logement: ['locataire','proprietaire','heberge','autre','proprietaire_vendeur','proprietaire_sans_vente'].includes(profil.situation_actuelle) ? profil.situation_actuelle : null,
      prix_ideal: contraintes?.tolerances?.prix_ideal || null,
      prix_max: contraintes?.tolerances?.prix_max_acceptable || null,
      verbatim_prix: contraintes?.tolerances?.verbatim_prix || null,
      intention_score: (typeof analyse?.intention_score === 'number' && analyse.intention_score >= 1 && analyse.intention_score <= 10) ? analyse.intention_score : 5,
      confidence_level: analyse?.confidence_level || 'fragile',
      statut_suivi: statutSuivi,
      derniere_visite_id: jobId,
      updated_at: new Date().toISOString(),
    };

    if (acquereurExistant) {
      const dedupNorm = (arr) => { const normalize = s => s.toLowerCase().trim().replace(/^(le |la |les |l'|un |une |des |du )/g, '').trim(); const seen = new Map(); return arr.filter(x => { if (!x) return false; const k = normalize(typeof x === 'string' ? x : JSON.stringify(x)); if (seen.has(k)) return false; seen.set(k, true); return true; }); };
      const mergedDealbreakers = dedupNorm([...(acquereurExistant.dealbreakers || []), ...(contraintes?.dealbreakers || [])]);
      const mergedObjections = dedupNorm([...(acquereurExistant.objections || []), ...(contraintes?.objections_negociables?.map((o) => o.verbatim) || [])]);
      const mergedPointsForts = dedupNorm([...(acquereurExistant.points_forts || []), ...(structuredOutput?.accroches_relance?.points_forts || []), ...(structuredOutput?.points_forts_bien || [])]);
      const mergedVigilance = dedupNorm([...(acquereurExistant.points_vigilance || []), ...(structuredOutput?.points_vigilance || [])]);
      const mergedSignaux = dedupNorm([...(acquereurExistant.signaux_achat || []), ...(structuredOutput?.signaux_achat || [])]);
      const mergedQuestions = dedupNorm([...(acquereurExistant.questions_a_creuser || []), ...(structuredOutput?.questions_a_creuser || [])]);
      const mergedPriorites = dedupNorm([...(acquereurExistant.priorites || []), ...(analyse?.priorites_acheteur || [])]);
      const updatePayload = { ...acquereurData, nombre_visites: (acquereurExistant.nombre_visites || 1) + 1, dealbreakers: mergedDealbreakers, objections: mergedObjections, points_forts: mergedPointsForts, points_vigilance: mergedVigilance, signaux_achat: mergedSignaux, questions_a_creuser: mergedQuestions, priorites: mergedPriorites, statut_suivi: statutSuivi, date_prochaine_relance: action?.delai ? calculateNextDate(action.delai) : null, action_suggeree: action?.argumentaire || null };
      if (agentId) updatePayload.agent_id = agentId;
      const { error: updateError } = await supabase.from('acquereurs').update(updatePayload).eq('id', acquereurExistant.id);
      if (updateError) { console.error('❌ [UPSERT UPDATE] acquereur_id=%s:', acquereurExistant.id, updateError.message); throw updateError; }
      const { error: errUpd1 } = await supabase.from('jobs').update({ acquereur_id: acquereurExistant.id }).eq('id', jobId);
      if (errUpd1) console.error('[DB-UPSERT] ✗ update job acquereur_id (existing):', errUpd1.message);
      acquereurId = acquereurExistant.id;
    } else {
      const insertPayload = { ...acquereurData, nombre_visites: 1, dealbreakers: contraintes?.dealbreakers || [], objections: contraintes?.objections_negociables?.map((o) => o.verbatim) || [], points_forts: [...(structuredOutput?.accroches_relance?.points_forts || []), ...(structuredOutput?.points_forts_bien || [])].filter((v, i, a) => a.indexOf(v) === i), points_vigilance: structuredOutput?.points_vigilance || [], signaux_achat: structuredOutput?.signaux_achat || [], questions_a_creuser: structuredOutput?.questions_a_creuser || [], priorites: analyse?.priorites_acheteur || [], date_prochaine_relance: action?.delai ? calculateNextDate(action.delai) : new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(), action_suggeree: action?.argumentaire || null, created_at: new Date().toISOString() };
      if (agentId) insertPayload.agent_id = agentId;
      const { data: newAcq, error: insertError } = await supabase.from('acquereurs').insert(insertPayload).select().single();
      if (insertError) { console.error('❌ [UPSERT INSERT] jobId=%s:', jobId, insertError.message); throw insertError; }
      const { error: errUpd2 } = await supabase.from('jobs').update({ acquereur_id: newAcq.id }).eq('id', jobId);
      if (errUpd2) console.error('[DB-UPSERT] ✗ update job acquereur_id (new):', errUpd2.message);
      acquereurId = newAcq.id;
    }

    // Upsert dossier AB
    if (!acquereurId || !bienId) {
      console.warn('⚠️ [dossiers_ab] skip upsert — acquereurId ou bienId manquant', { jobId, acquereurId, bienId });
    } else {
      try {
        const upsertPayload = { acquereur_id: acquereurId, bien_id: bienId };
        if (agentId) upsertPayload.agent_id = agentId;
        const { error: dErr } = await supabase.from('dossiers_ab').upsert(upsertPayload, { onConflict: 'acquereur_id,bien_id' });
        if (dErr) { console.error('❌ [dossiers_ab upsert]', { acquereurId, bienId, error: dErr.message }); }
        else {
          console.log('✅ [dossiers_ab] upsert OK:', { acquereurId, bienId });
          const score = analyse?.intention_score ?? 5;
          const enrichPayload = { intention_score: score, statut: score >= 8 ? 'Chaud' : score >= 5 ? 'Tiede' : 'Froid', dernier_job_id: jobId, nb_visites: 1 };
          const pfBien = [...(structuredOutput?.accroches_relance?.points_forts || []), ...(structuredOutput?.points_forts_bien || [])].filter((v, i, a) => a.indexOf(v) === i);
          if (pfBien.length) enrichPayload.points_forts = pfBien;
          if (structuredOutput?.points_vigilance?.length) enrichPayload.points_faibles = structuredOutput.points_vigilance;
          if (structuredOutput?.signaux_achat?.length) enrichPayload.signaux_achat = structuredOutput.signaux_achat;
          if (structuredOutput?.questions_a_creuser?.length) enrichPayload.questions_a_creuser = structuredOutput.questions_a_creuser;
          const { error: enrichErr } = await supabase.from('dossiers_ab').update(enrichPayload).eq('acquereur_id', acquereurId).eq('bien_id', bienId);
          if (enrichErr) console.warn('⚠️ [dossiers_ab] enrichissement optionnel raté:', enrichErr.message);
        }
      } catch (dossErr) { console.error('❌ [dossiers_ab upsert] exception:', dossErr.message); }
    }
  } catch (err) { console.error('❌ [upsertAcquereur]', { jobId, nomAcquereur, error: err.message }); }
}

async function linkBienToJob(jobId, meta = {}) {
  if (!supabase) return;
  const adresse = (meta.adresse || meta.bien_adresse || '').trim();
  if (!adresse) return;
  try {
    const { data: jobRow } = await supabase.from('jobs').select('agent_id').eq('id', jobId).single();
    const agentId = jobRow?.agent_id || null;
    let bienFind = supabase.from('biens').select('id').ilike('adresse', adresse);
    if (agentId) bienFind = bienFind.eq('agent_id', agentId);
    const { data: existing, error: findErr } = await bienFind.maybeSingle();
    if (findErr) console.error('❌ [linkBienToJob] recherche bien:', findErr.message);
    let bienId;
    if (existing) { bienId = existing.id; }
    else {
      const insertBien = { adresse };
      if (agentId) insertBien.agent_id = agentId;
      const { data: inserted, error } = await supabase.from('biens').upsert(insertBien, { onConflict: 'adresse' }).select('id').single();
      if (error) throw error;
      bienId = inserted.id;
    }
    const { updateJob } = require('./pipeline');
    await updateJob(jobId, { bien_id: bienId });
    console.log('✅ [linkBienToJob] bien lié:', { jobId, bienId, adresse });
  } catch (e) { console.error('❌ [linkBienToJob]', { jobId, adresse, error: e.message }); }
}

async function rattacherContreVisite(jobId, acquereurIdExistant, structuredOutput) {
  if (!supabase) return false;
  if (!/^[0-9a-f-]{36}$/i.test(acquereurIdExistant)) { console.warn('[contre-visite] UUID invalide:', acquereurIdExistant); return false; }
  const { data: acqExist } = await supabase.from('acquereurs').select('id, nombre_visites').eq('id', acquereurIdExistant).maybeSingle();
  if (!acqExist) { console.warn('[contre-visite] Acquéreur introuvable → fallback'); return false; }
  const { error: errUpd3 } = await supabase.from('jobs').update({ acquereur_id: acquereurIdExistant }).eq('id', jobId);
  if (errUpd3) console.error('[DB-UPSERT] ✗ update job acquereur_id (contre-visite):', errUpd3.message);
  const analyseNew = structuredOutput?.analyse_decision || {};
  const updateAcq = { nombre_visites: (acqExist.nombre_visites || 1) + 1, derniere_visite_id: jobId, updated_at: new Date().toISOString() };
  if (analyseNew.intention_score != null) updateAcq.intention_score = analyseNew.intention_score;
  if (analyseNew.confidence_level) updateAcq.confidence_level = analyseNew.confidence_level;
  if (structuredOutput?.action_immediate?.argumentaire) updateAcq.action_suggeree = structuredOutput.action_immediate.argumentaire;
  const { error: errUpd4 } = await supabase.from('acquereurs').update(updateAcq).eq('id', acquereurIdExistant);
  if (errUpd4) console.error('[DB-UPSERT] ✗ update acquereur (contre-visite):', errUpd4.message);
  const { data: jobRow } = await supabase.from('jobs').select('bien_id, agent_id').eq('id', jobId).single();
  const bienId = jobRow?.bien_id || null;
  if (bienId) {
    try {
      const { data: dossierExist } = await supabase.from('dossiers_ab').select('nb_visites').eq('acquereur_id', acquereurIdExistant).eq('bien_id', bienId).maybeSingle();
      if (dossierExist) { const { error: errUpd5 } = await supabase.from('dossiers_ab').update({ nb_visites: (dossierExist.nb_visites || 1) + 1, dernier_job_id: jobId, date_derniere_visite: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('acquereur_id', acquereurIdExistant).eq('bien_id', bienId); if (errUpd5) console.error('[DB-UPSERT] ✗ update dossier_ab (contre-visite):', errUpd5.message); }
      else { const { error: errIns1 } = await supabase.from('dossiers_ab').insert({ acquereur_id: acquereurIdExistant, bien_id: bienId, dernier_job_id: jobId, nb_visites: 1, date_derniere_visite: new Date().toISOString(), agent_id: jobRow?.agent_id || null }); if (errIns1) console.error('[DB-UPSERT] ✗ insert dossier_ab (contre-visite):', errIns1.message); }
    } catch (dabErr) { if (!/relation.*does not exist|42P01|column.*does not exist|42703/i.test(dabErr.message || '')) console.error('⚠️ [contre-visite] dossiers_ab:', dabErr.message); }
    const { error: tlErr } = await supabase.from('timeline_events').insert({ acquereur_id: acquereurIdExistant, bien_id: bienId, job_id: jobId, type: 'contre_visite', type_event: 'contre_visite', source: 'auto', date_event: new Date().toISOString() });
    if (tlErr) console.error('⚠️ [contre-visite] timeline_event:', tlErr.message);
  }
  return true;
}

module.exports = { upsertAcquereurFromJob, linkBienToJob, rattacherContreVisite };
