#!/usr/bin/env node
const { createClient } = require('@supabase/supabase-js');
require('dotenv').config();

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.error('❌ SUPABASE_URL ou SUPABASE_ANON_KEY manquants dans .env');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseKey);

(async () => {
  try {
    console.log('📋 Backfill dossiers_ab depuis jobs DONE...');
    
    // Get jobs with acquereur_id and bien_id
    const { data: jobs, error: jobsErr } = await supabase
      .from('jobs')
      .select('id, acquereur_id, bien_id, created_at, agent_id')
      .eq('status', 'DONE')
      .not('acquereur_id', 'is', null)
      .not('bien_id', 'is', null);
    
    if (jobsErr) throw jobsErr;
    
    console.log(`✅ Found ${jobs.length} DONE jobs with acquereur_id and bien_id`);
    
    if (jobs.length === 0) {
      console.log('ℹ️  No jobs to backfill');
      process.exit(0);
    }

    // Get existing dossiers_ab to avoid conflicts
    const { data: existing } = await supabase
      .from('dossiers_ab')
      .select('acquereur_id, bien_id');

    const existingPairs = new Set(
      existing?.map(d => `${d.acquereur_id}:${d.bien_id}`) || []
    );

    console.log(`ℹ️  Existing dossiers_ab: ${existing?.length || 0}`);

    // Prepare dossier rows, keeping only latest job per (acquereur_id, bien_id) pair
    const dossierMap = new Map();
    jobs.forEach(j => {
      const key = `${j.acquereur_id}:${j.bien_id}`;
      const existing = dossierMap.get(key);
      // Keep the most recent job (by created_at)
      if (!existing || new Date(j.created_at) > new Date(existing.created_at)) {
        dossierMap.set(key, j);
      }
    });
    
    const dossierRows = Array.from(dossierMap.values()).map(j => ({
      acquereur_id: j.acquereur_id,
      bien_id: j.bien_id,
      dernier_job_id: j.id,
      date_derniere_visite: j.created_at,
      nb_visites: 1,
      agent_id: j.agent_id,
    }));

    // Filter to only new rows
    const newDossiers = dossierRows.filter(
      d => !existingPairs.has(`${d.acquereur_id}:${d.bien_id}`)
    );

    if (newDossiers.length === 0) {
      console.log('ℹ️  All jobs already in dossiers_ab');
    } else {
      const { error: insertErr } = await supabase
        .from('dossiers_ab')
        .insert(newDossiers);

      if (insertErr) throw insertErr;
      console.log(`✅ Inserted ${newDossiers.length} new dossiers_ab`);
    }

    // Verify count
    const { data: count, error: countErr } = await supabase
      .from('dossiers_ab')
      .select('*', { count: 'exact', head: true });

    if (!countErr) {
      console.log(`\n📊 Total dossiers_ab now: ${count}`);
    }

    process.exit(0);
  } catch (err) {
    console.error('❌ Error:', err.message);
    process.exit(1);
  }
})();
