#!/usr/bin/env node
/**
 * scripts/scrape-biens.js
 * Scrape annonces immobilières via Apify → upsert dans biens Supabase
 * Usage : node scripts/scrape-biens.js
 */

require('dotenv').config();
const { ApifyClient } = require('apify-client');
const { createClient } = require('@supabase/supabase-js');

const APIFY_KEY = process.env.APIFY_API_KEY;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!APIFY_KEY) { console.error('❌ APIFY_API_KEY manquante dans .env'); process.exit(1); }
if (!SUPABASE_URL || !SUPABASE_KEY) { console.error('❌ SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY manquante'); process.exit(1); }

const apify = new ApifyClient({ token: APIFY_KEY });
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// Scraper Leboncoin Apify
const ACTOR_ID = 'ahmed_hrid/leboncoin-immobilier-scraper';

async function scrapeAnnonces() {
  console.log('🔍 Lancement du scraper Leboncoin via Apify...');
  console.log('   Paramètres : Paris, appartements à vendre, max 15 annonces\n');

  const run = await apify.actor(ACTOR_ID).call({
    location: 'Paris',
    category: '9',
    maxItems: 15,
  }, { timeout: 120 });

  console.log(`✅ Scraper terminé (run ID: ${run.id})\n`);

  const { items } = await apify.dataset(run.defaultDatasetId).listItems();
  console.log(`📦 ${items.length} annonces récupérées\n`);
  return items;
}

function extractBien(item) {
  // Adapter selon la structure Leboncoin/SeLoger Apify
  const adresse = item.address || item.location || item.city || item.title || null;
  if (!adresse) return null;

  const prix = parseInt(item.price || item.priceValue || item.prix || 0, 10) || null;
  const surface = parseInt(item.surface || item.area || item.livingArea || item.square || 0, 10) || null;

  // Leboncoin met souvent les infos dans attributes
  const attrs = item.attributes || item.properties || {};
  const getAttr = (keys) => {
    for (const k of keys) {
      if (attrs[k]) return attrs[k];
      if (item[k]) return item[k];
    }
    return null;
  };

  return {
    adresse: adresse.trim().slice(0, 500),
    prix,
    surface,
    nb_pieces: parseInt(getAttr(['rooms', 'nbRooms', 'nb_pieces', 'pieces']) || 0, 10) || null,
    nb_chambres: parseInt(getAttr(['bedrooms', 'nbBedrooms', 'nb_chambres', 'chambres']) || 0, 10) || null,
    description: (item.description || item.body || item.text || '').trim().slice(0, 5000) || null,
    photos: Array.isArray(item.photos || item.images || item.urls)
      ? (item.photos || item.images || item.urls).slice(0, 10).map(p => typeof p === 'string' ? p : p.url || p.src || p.thumb || '')
      : [],
    dpe: getAttr(['dpe', 'energyClass', 'energy_rate', 'energyPerformance']) || null,
    etage: getAttr(['floor', 'etage']) ? String(getAttr(['floor', 'etage'])) : null,
  };
}

async function upsertBiens(biens) {
  let inserted = 0;
  let updated = 0;
  let skipped = 0;

  for (const bien of biens) {
    if (!bien || !bien.adresse) { skipped++; continue; }

    try {
      // Check if exists
      const { data: existing } = await supabase
        .from('biens')
        .select('id')
        .ilike('adresse', bien.adresse)
        .maybeSingle();

      if (existing) {
        // Update with enriched data
        const updatePayload = {};
        if (bien.prix) updatePayload.prix = bien.prix;
        if (bien.surface) updatePayload.surface = bien.surface;
        if (bien.nb_pieces) updatePayload.nb_pieces = bien.nb_pieces;
        if (bien.nb_chambres) updatePayload.nb_chambres = bien.nb_chambres;
        if (bien.description) updatePayload.description = bien.description;
        if (bien.photos && bien.photos.length) updatePayload.photos = bien.photos;
        if (bien.dpe) updatePayload.dpe = bien.dpe;
        if (bien.etage) updatePayload.etage = bien.etage;

        if (Object.keys(updatePayload).length) {
          await supabase.from('biens').update(updatePayload).eq('id', existing.id);
          updated++;
          console.log(`  📝 Mis à jour : ${bien.adresse} (${bien.prix ? bien.prix + '€' : 'prix ?'})`);
        } else {
          skipped++;
        }
      } else {
        // Insert new
        const { error } = await supabase.from('biens').insert(bien);
        if (error) {
          if (error.code === '23505') { skipped++; continue; } // duplicate
          console.error(`  ❌ Erreur insert ${bien.adresse}:`, error.message);
          skipped++;
          continue;
        }
        inserted++;
        console.log(`  ✅ Inséré : ${bien.adresse} — ${bien.prix ? bien.prix + '€' : '?'} · ${bien.surface ? bien.surface + 'm²' : '?'} · ${bien.nb_pieces || '?'} pièces`);
      }
    } catch (err) {
      console.error(`  ❌ Erreur ${bien.adresse}:`, err.message);
      skipped++;
    }
  }

  return { inserted, updated, skipped };
}

async function main() {
  console.log('=== SCRAPE BIENS IMMOBILIERS ===\n');

  try {
    const annonces = await scrapeAnnonces();
    const biens = annonces.map(extractBien).filter(Boolean);
    console.log(`🏠 ${biens.length} biens valides extraits\n`);

    if (!biens.length) {
      console.log('Aucun bien à insérer.');
      return;
    }

    const result = await upsertBiens(biens);
    console.log(`\n=== RÉSUMÉ ===`);
    console.log(`  📦 ${annonces.length} annonces scrappées`);
    console.log(`  ✅ ${result.inserted} insérées`);
    console.log(`  📝 ${result.updated} mises à jour`);
    console.log(`  ⏭️  ${result.skipped} ignorées`);
  } catch (err) {
    console.error('\n❌ Erreur fatale:', err.message);
    if (err.message.includes('401') || err.message.includes('403')) {
      console.error('   → Vérifiez votre APIFY_API_KEY');
    }
    process.exit(1);
  }
}

main();
