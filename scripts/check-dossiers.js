#!/usr/bin/env node
const { createClient } = require('@supabase/supabase-js');
require('dotenv').config();

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY);

(async () => {
  const { data, error } = await supabase
    .from('dossiers_ab')
    .select('acquereur_id, bien_id');
  
  console.log('Error:', error?.message);
  console.log('Count:', data?.length);
  console.log('Data:', data?.slice(0, 3));
  
  process.exit(0);
})();
