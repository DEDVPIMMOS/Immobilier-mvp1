#!/usr/bin/env node
/**
 * scripts/fill-biens-melo.js
 * Remplit la table biens avec de vraies annonces via l'API Melo
 * Usage : node scripts/fill-biens-melo.js
 */

require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { searchProperties, mapMeloToBien } = require('../src/services/melo');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function main() {
  console.log('=== FILL BIENS VIA MELO API ===\n');

  // Clean old scraped biens (keep those linked to dossiers/jobs)
  console.log('🧹 Nettoyage anciens biens scrappés...');
  const { data: cleaned } = await supabase.from('biens').delete()
    .not('id', 'in', `(SELECT DISTINCT bien_id FROM dossiers_ab WHERE bien_id IS NOT NULL UNION SELECT DISTINCT bien_id FROM jobs WHERE bien_id IS NOT NULL UNION SELECT DISTINCT bien_id FROM actions_suivi WHERE bien_id IS NOT NULL)`)
    .neq('source_id', null)
    .select('id');
  // Fallback: delete non-referenced biens without source_id that have no FK
  try {
    await supabase.rpc('exec_sql', { sql: "DELETE FROM biens WHERE id NOT IN (SELECT DISTINCT bien_id FROM dossiers_ab WHERE bien_id IS NOT NULL UNION SELECT DISTINCT bien_id FROM jobs WHERE bien_id IS NOT NULL UNION SELECT DISTINCT bien_id FROM actions_suivi WHERE bien_id IS NOT NULL)" });
  } catch (_) {}
  console.log(`  ${cleaned?.length || '?'} anciens biens supprimés\n`);

  // Fetch from Melo — get lots of results, filter Paris client-side
  console.log('🔍 Appel API Melo — appartements, 600k-3M (toute France, filtre Paris côté client)...');
  const items = await searchProperties({
    propertyType: 'apartment',
    priceMin: 600000,
    priceMax: 3000000,
    limit: 1000,
  });
  console.log(`📦 ${items.length} annonces reçues de l'API\n`);

  // Map and filter — keep only Paris
  const isParisItem = (item) => {
    const a = (item.adverts || [])[0] || {};
    const txt = ((a.title || '') + ' ' + (a.description || '') + ' ' + (a.url || '')).toLowerCase();
    return txt.includes('paris') || txt.includes('75001') || txt.includes('75002') || txt.includes('75003') ||
      txt.includes('75004') || txt.includes('75005') || txt.includes('75006') || txt.includes('75007') ||
      txt.includes('75008') || txt.includes('75009') || txt.includes('75010') || txt.includes('75011') ||
      txt.includes('75012') || txt.includes('75013') || txt.includes('75014') || txt.includes('75015') ||
      txt.includes('75016') || txt.includes('75116') || txt.includes('75017') || txt.includes('75018') ||
      txt.includes('75019') || txt.includes('75020') || /\b75\d{3}\b/.test(txt);
  };

  const parisItems = items.filter(isParisItem);
  console.log(`🗼 ${parisItems.length} annonces Paris détectées\n`);

  const biens = parisItems.map(mapMeloToBien).filter(b => {
    if (!b.prix || b.prix < 100000) return false; // filter locations (prix < 100k = loyer)
    if (!b.source_id) return false;
    return true;
  });
  console.log(`🏠 ${biens.length} biens valides (prix ≥ 600k + description)\n`);

  // Upsert
  let inserted = 0, skipped = 0;
  for (const bien of biens) {
    try {
      const { data: existing } = await supabase.from('biens').select('id').eq('source_id', bien.source_id).maybeSingle();
      if (existing) { skipped++; continue; }
      const { error } = await supabase.from('biens').insert(bien);
      if (error) {
        if (error.code === '23505') { skipped++; continue; }
        console.error(`  ❌ ${bien.titre?.slice(0, 40)}:`, error.message);
        skipped++;
        continue;
      }
      inserted++;
      const hasPhotos = bien.photos?.length ? `📷${bien.photos.length}` : '';
      const hasDpe = bien.dpe ? `DPE:${bien.dpe}` : '';
      console.log(`  ✅ ${bien.titre?.slice(0, 50)} — ${bien.prix}€ ${hasPhotos} ${hasDpe}`);
    } catch (err) { console.error(`  ❌`, err.message); skipped++; }
  }

  console.log(`\n=== RÉSUMÉ ===`);
  console.log(`  ✅ ${inserted} insérés`);
  console.log(`  ⏭️  ${skipped} ignorés (doublons)`);

  // Stats complétude
  const { data: biensAll } = await supabase.from('biens').select('id, photos, nb_chambres, dpe, url, etage');
  if (biensAll) {
    const total = biensAll.length;
    const avecPhotos = biensAll.filter(b => b.photos && JSON.stringify(b.photos) !== '[]').length;
    const avecChambres = biensAll.filter(b => b.nb_chambres != null).length;
    const avecDpe = biensAll.filter(b => b.dpe != null).length;
    const avecUrl = biensAll.filter(b => b.url != null).length;
    const avecEtage = biensAll.filter(b => b.etage != null).length;
    console.log(`\n📊 COMPLÉTUDE (${total} biens) :`);
    console.log(`  📷 Photos : ${avecPhotos}/${total} (${Math.round(avecPhotos/total*100)}%)`);
    console.log(`  🛏 Chambres : ${avecChambres}/${total} (${Math.round(avecChambres/total*100)}%)`);
    console.log(`  ⚡ DPE : ${avecDpe}/${total} (${Math.round(avecDpe/total*100)}%)`);
    console.log(`  🔗 URL : ${avecUrl}/${total} (${Math.round(avecUrl/total*100)}%)`);
    console.log(`  🏢 Étage : ${avecEtage}/${total} (${Math.round(avecEtage/total*100)}%)`);
  }
}

main().catch(e => { console.error('❌', e.message); process.exit(1); });
