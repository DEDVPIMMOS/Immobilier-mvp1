#!/usr/bin/env node
const { createClient } = require('@supabase/supabase-js');
require('dotenv').config();
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY);

(async () => {
  const jobId = '550e8400-e29b-41d4-a716-446655440000';
  const { data, error } = await supabase
    .from('jobs')
    .insert({
      id: jobId,
      status: 'DONE',
      agent_id: 'a5e624ac-e75e-4d93-b1bc-0fc2e453fc3b',
      transcript_raw: 'Bonjour, je suis très intéressé par ce bien immobilier',
      transcript_clean: 'Intéressé par bien immobilier',
      output_vendor: 'Client très enthousiaste, envisage visite, grande famille',
      output_internal: 'Lead chaud - signalement prix élevé, demander avis conjoint',
      acquereur_id: '0b575c82-d374-48b5-a2ef-0d8f2ffd2c11',
      bien_id: '24608afc-2a50-43b2-b3c3-cdc73b995eb7'
    })
    .select()
    .single();
  
  if (error) {
    console.error('❌ Error:', error.message);
    process.exit(1);
  }
  
  console.log('✅ Test job created:', jobId);
  console.log('Status:', data.status);
  
  process.exit(0);
})();
