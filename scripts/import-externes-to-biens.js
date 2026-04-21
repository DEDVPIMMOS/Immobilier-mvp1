#!/usr/bin/env node
/**
 * scripts/import-externes-to-biens.js
 * Copie les annonces de biens_externes vers biens (upsert sur adresse)
 * Usage : node scripts/import-externes-to-biens.js
 */

require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function main() {
  console.log('=== IMPORT BIENS EXTERNES → BIENS ===\n');

  const { data: externes, error } = await supabase
    .from('biens_externes')
    .select('adresse, ville, quartier, code_postal, prix, surface, nb_pieces, nb_chambres, etage, dpe, description, photos')
    .order('created_at', { ascending: false });

  if (error) { console.error('❌ Erreur lecture biens_externes:', error.message); process.exit(1); }
  if (!externes || !externes.length) { console.log('Aucun bien externe à importer.'); return; }

  console.log(`📦 ${externes.length} biens externes trouvés\n`);

  let inserted = 0, updated = 0, skipped = 0;

  for (const ext of externes) {
    const adresse = ext.adresse || [ext.ville, ext.quartier, ext.code_postal].filter(Boolean).join(', ');
    if (!adresse || adresse.length < 5) { skipped++; continue; }

    const payload = { adresse: adresse.trim().slice(0, 500) };
    if (ext.prix) payload.prix = ext.prix;
    if (ext.surface) payload.surface = ext.surface;
    if (ext.nb_pieces) payload.nb_pieces = ext.nb_pieces;
    if (ext.nb_chambres) payload.nb_chambres = ext.nb_chambres;
    if (ext.etage) payload.etage = ext.etage;
    if (ext.dpe) payload.dpe = ext.dpe;
    if (ext.description) payload.description = ext.description.slice(0, 5000);
    if (ext.photos && ext.photos.length) payload.photos = ext.photos;

    try {
      const { data: existing } = await supabase
        .from('biens')
        .select('id')
        .ilike('adresse', adresse.trim())
        .maybeSingle();

      if (existing) {
        await supabase.from('biens').update(payload).eq('id', existing.id);
        updated++;
        console.log(`  📝 Mis à jour : ${adresse.slice(0, 60)}`);
      } else {
        const { error: insErr } = await supabase.from('biens').insert(payload);
        if (insErr) {
          if (insErr.code === '23505') { skipped++; continue; }
          console.error(`  ❌ ${adresse.slice(0, 40)}:`, insErr.message);
          skipped++; continue;
        }
        inserted++;
        console.log(`  ✅ Inséré : ${adresse.slice(0, 60)} — ${ext.prix ? ext.prix + '€' : '?'}`);
      }
    } catch (err) {
      console.error(`  ❌ ${adresse.slice(0, 40)}:`, err.message);
      skipped++;
    }
  }

  console.log(`\n=== RÉSUMÉ ===`);
  console.log(`  ✅ ${inserted} insérés`);
  console.log(`  📝 ${updated} mis à jour`);
  console.log(`  ⏭️  ${skipped} ignorés`);
  console.log(`  📊 Total : ${inserted + updated} biens importés depuis biens_externes vers biens`);
}

main();
