#!/usr/bin/env node
const { createClient } = require('@supabase/supabase-js');
require('dotenv').config();

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY);

(async () => {
  const { data } = await supabase
    .from('jobs')
    .select('id, acquereur_id, bien_id, status')
    .eq('status', 'DONE')
    .not('acquereur_id', 'is', null)
    .not('bien_id', 'is', null);
  
  console.log('Jobs found:', data?.length);
  const pairs = {};
  data?.forEach(j => {
    const key = `${j.acquereur_id}:${j.bien_id}`;
    if (pairs[key]) {
      console.log('DUPLICATE:', key, 'jobs:', j.id, pairs[key]);
    } else {
      pairs[key] = j.id;
    }
  });
  console.log('Unique pairs:', Object.keys(pairs).length);
  
  // Check dossiers_ab
  const { data: dossiers } = await supabase.from('dossiers_ab').select('*');
  console.log('Dossiers_ab count:', dossiers?.length);
  
  process.exit(0);
})();
