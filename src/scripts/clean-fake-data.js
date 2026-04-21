#!/usr/bin/env node
/**
 * Supprime toutes les données de test (respecte l'ordre FK).
 * Ne touche PAS à la table biens.
 * Usage : node src/scripts/clean-fake-data.js
 */

require('dotenv').config();
const { supabase } = require('../shared/supabase');

const TABLES = [
  'timeline_events',
  'actions_suivi',
  'feedbacks',
  'dossiers_ab',
  'dossier_ab',
  'jobs',
  'acquereurs',
];

async function main() {
  console.log('=== CLEAN FAKE DATA ===\n');

  // Casser la FK circulaire jobs ↔ acquereurs
  const { error: fkErr } = await supabase.from('acquereurs').update({ derniere_visite_id: null }).neq('id', '00000000-0000-0000-0000-000000000000');
  if (fkErr) console.log(`⚠️  nullify derniere_visite_id: ${fkErr.message}`);
  else console.log('🔗 acquereurs.derniere_visite_id → null');

  for (const table of TABLES) {
    const { error } = await supabase.from(table).delete().neq('id', '00000000-0000-0000-0000-000000000000');
    if (error) {
      console.log(`❌ ${table}: ${error.message}`);
    } else {
      console.log(`🗑️  ${table} — vidée`);
    }
  }

  console.log('\n✅ Toutes les données de test supprimées');
}

main().catch(e => { console.error('❌ Fatal:', e.message); process.exit(1); });
