/**
 * services/post-job-actions.js
 * Actions post-job : relance initiale, email CR, webhook, scoring, timeline
 * Extrait depuis pipeline.js
 */

const { supabase } = require('../../shared/supabase');
const { calculatePriorite, deriveStatutFromScore } = require('../scoring/score');

async function ensureInitialAction(jobId) {
  if (!supabase) return;
  try {
    const { data: job, error: jobErr } = await supabase.from('jobs').select('id, acquereur_id, bien_id, created_at, structured_output, input_meta_json, output_vendor, output_internal, agent_id').eq('id', jobId).single();
    if (jobErr || !job) { console.error('❌ [ACTION] Job non trouvé:', jobErr); return; }
    if (!job.acquereur_id) return;
    const action = job.structured_output?.action_immediate || {};
    const typeAction = action.type || 'relance';
    const { data: existingAction } = await supabase.from('actions_suivi').select('id').eq('job_id', jobId).limit(1);
    if (existingAction && existingAction.length > 0) return;
    const { data: acquereur } = await supabase.from('acquereurs').select('nom, email, telephone, date_prochaine_relance, action_suggeree, intention_score').eq('id', job.acquereur_id).single();

    // Load agent preferences for delays
    let prefs = null;
    try {
      let pq = supabase.from('agent_preferences').select('*');
      if (job.agent_id) pq = pq.eq('agent_id', job.agent_id);
      const { data: p } = await pq.maybeSingle();
      prefs = p;
    } catch (_) {}
    const score = acquereur?.intention_score || 5;
    const prefDelai = prefs ? (score >= 8 ? prefs.relance_coup_de_coeur_delai : score >= 5 ? prefs.relance_interesse_delai : score >= 2 ? prefs.relance_pas_convaincu_delai : prefs.relance_perdu_delai) : null;

    let datePrevue = null;
    if (acquereur?.date_prochaine_relance) { datePrevue = acquereur.date_prochaine_relance; }
    else {
      const delaiStr = action.delai && String(action.delai).startsWith('J+') ? action.delai : (prefDelai || 'J+3');
      if (!delaiStr) { console.log('[ACTION] Pas de relance pour score', score); return; }
      const jours = parseInt(String(delaiStr).replace('J+', ''), 10) || 3;
      const dateVisite = new Date(job.created_at);
      dateVisite.setDate(dateVisite.getDate() + jours);
      datePrevue = dateVisite.toISOString();
    }
    const argumentaire = action.argumentaire || acquereur?.action_suggeree || 'Relance standard';
    const priorite = calculatePriorite(acquereur?.intention_score);
    const agentIdAction = job.agent_id || null;
    const { error: insertErr } = await supabase.from('actions_suivi').insert({ acquereur_id: job.acquereur_id, bien_id: job.bien_id || null, job_id: jobId, agent_id: agentIdAction, type: typeAction, type_action: typeAction, delai: action.delai || null, date_prevue: datePrevue, priorite, statut: 'a_faire', argumentaire, objet_email_suggere: action.objet_email_suggere || '' });
    if (insertErr) { console.error('❌ [ACTION] Erreur insertion:', insertErr); return; }

    // Action CR vendeur suivi — délai configurable (défaut J+12)
    try {
      const crSuiviDelai = prefs?.cr_suivi_delai || 'J+12';
      const joursSuivi = parseInt(String(crSuiviDelai).replace('J+', ''), 10) || 12;
      const dateSuivi = new Date(job.created_at);
      dateSuivi.setDate(dateSuivi.getDate() + joursSuivi);
      const { error: errIns1 } = await supabase.from('actions_suivi').insert({
        acquereur_id: job.acquereur_id, bien_id: job.bien_id || null, job_id: jobId,
        agent_id: agentIdAction, type: 'cr_vendeur_suivi', type_action: 'cr_vendeur_suivi',
        date_prevue: dateSuivi.toISOString(), priorite: 'normale', statut: 'a_faire',
        argumentaire: 'CR de suivi propriétaire — informer de l\'avancement du dossier ' + (acquereur?.nom || '')
      });
      if (errIns1) console.error('[ACTION] ✗ insert cr_vendeur_suivi:', errIns1.message);
      console.log('[ACTION] CR vendeur suivi planifié pour', dateSuivi.toISOString().slice(0, 10));
    } catch (suiviErr) { console.warn('[ACTION] CR suivi non bloquant:', suiviErr.message); }

    // Email CR vendeur
    try {
      const emailVendeur = job.input_meta_json?.email_proprietaire || job.input_meta_json?.email_vendeur;
      const crVendeur = job.output_vendor || job.structured_output?.compte_rendu_vendeur || job.structured_output?.cr_vendeur;
      if (emailVendeur && crVendeur && process.env.RESEND_API_KEY) {
        let bienAdresse = job.input_meta_json?.adresse || null;
        if (!bienAdresse && job.bien_id) { const { data: bien } = await supabase.from('biens').select('adresse').eq('id', job.bien_id).single(); bienAdresse = bien?.adresse; }
        const { sendCRVendeur } = require('../../../services/email');
        const sent = await sendCRVendeur(emailVendeur, acquereur?.nom, bienAdresse, crVendeur);
        if (sent) console.log('[EMAIL] CR vendeur envoyé');
      }
    } catch (emailErr) { console.warn('[EMAIL] Envoi non bloquant:', emailErr.message); }

    // Score évolutif
    try { const { data: newScore, error: rpcErr } = await supabase.rpc('recalculate_intention_score', { p_acquereur_id: job.acquereur_id }); } catch (rpcE) { if (!rpcE.message?.includes('function') && !rpcE.message?.includes('does not exist')) console.warn('⚠️ [SCORE] Recalcul skip:', rpcE.message); }

    // Dossier AB + Timeline
    try {
      const score2 = acquereur?.intention_score ?? job.structured_output?.analyse_decision?.intention_score ?? 5;
      const statut = deriveStatutFromScore(score2);
      const { data: dossierRows, error: dErr } = await supabase.from('dossiers_ab').upsert({ acquereur_id: job.acquereur_id, bien_id: job.bien_id, agent_id: job.agent_id, dernier_job_id: jobId, intention_score: score2, statut }, { onConflict: 'acquereur_id,bien_id' }).select('id');
      if (dErr) console.error('❌ [TIMELINE] dossier_ab upsert failed:', dErr.message);
      const dossier = dossierRows?.[0];
      if (!dErr && dossier && dossier.id) {
        const noteVisite = job.structured_output?.action_immediate?.argumentaire || 'Visite effectuée';
        console.log('📝 [TIMELINE] Inserting timeline event for dossier:', dossier.id, 'job:', jobId);
        const { error: tlErr } = await supabase.from('timeline_events').insert({ dossier_ab_id: dossier.id, acquereur_id: job.acquereur_id, bien_id: job.bien_id, type: 'visite', type_event: 'visite', date: job.created_at || new Date().toISOString(), date_event: job.created_at || new Date().toISOString(), job_id: jobId, agent_id: job.agent_id, source: 'auto', note: noteVisite });
        if (tlErr) console.error('❌ [TIMELINE] insert failed:', tlErr.message);
        else console.log('✅ [TIMELINE] Event créé pour dossier', dossier.id);
      } else if (!dErr) {
        console.warn('⚠️ [TIMELINE] Upsert OK mais pas de dossier retourné');
      }
    } catch (dE) { console.warn('[DOSSIER/TIMELINE] Skip:', dE.message); }

    // Webhook alerte acquéreur chaud
    const scoreChaud = acquereur?.intention_score ?? job.structured_output?.analyse_decision?.intention_score;
    if (scoreChaud >= 8 && process.env.WEBHOOK_URL) {
      let bienAdresse = null;
      if (job.bien_id) { const { data: bien } = await supabase.from('biens').select('adresse').eq('id', job.bien_id).single(); bienAdresse = bien?.adresse; }
      try { await fetch(process.env.WEBHOOK_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'acquereur_chaud', acquereur: { nom: acquereur?.nom, email: acquereur?.email, telephone: acquereur?.telephone, score: scoreChaud }, bien: { adresse: bienAdresse }, timestamp: new Date().toISOString() }) }); console.log('[WEBHOOK] Alerte acquéreur chaud envoyée'); } catch (err) { console.error('[WEBHOOK] Erreur (non bloquante):', err.message); }
    }
  } catch (err) { console.error('❌ [ACTION] Exception:', err.message); }
}

module.exports = { ensureInitialAction };
