/**
 * config/supabase.js
 * Initialisation du client Supabase (service_role bypass RLS)
 */

const { createClient } = require('@supabase/supabase-js');

// Supabase (table jobs) — service_role bypass RLS, recommandé pour le backend
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
const supabase = supabaseUrl && supabaseKey
  ? createClient(supabaseUrl, supabaseKey)
  : null;

module.exports = { supabase };
