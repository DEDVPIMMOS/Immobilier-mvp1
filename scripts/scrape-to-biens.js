#!/usr/bin/env node
/**
 * scripts/scrape-to-biens.js
 * Scrape SeLoger via azzouzana → insère dans table biens avec données complètes
 * Usage : node scripts/scrape-to-biens.js --max 50
 *         node scripts/scrape-to-biens.js --url "https://www.seloger.com/list.htm?..." --max 50
 */

require('dotenv').config();
const { ApifyClient } = require('apify-client');
const { createClient } = require('@supabase/supabase-js');

const apify = new ApifyClient({ token: process.env.APIFY_API_KEY });
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const ACTOR_ID = 'azzouzana/seloger-mass-products-scraper-by-search-url';

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = { max: 50 };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--url') opts.url = args[++i];
    if (args[i] === '--max') opts.max = parseInt(args[++i], 10);
    if (args[i] === '--prix-min') opts.prixMin = parseInt(args[++i], 10);
    if (args[i] === '--prix-max') opts.prixMax = parseInt(args[++i], 10);
  }
  return opts;
}

function buildUrl(opts) {
  if (opts.url) return opts.url;
  const pMin = opts.prixMin || 600000;
  const pMax = opts.prixMax || 3000000;
  return `https://www.seloger.com/list.htm?projects=2&types=1&places=[{ci:750056}]&price=${pMin}/${pMax}&enterprise=0&qsVersion=1.0`;
}

function extractNum(str) {
  if (!str) return null;
  const m = String(str).replace(/\s/g, '').match(/\d+/);
  return m ? parseInt(m[0], 10) || null : null;
}

function extractFact(facts, type) {
  if (!Array.isArray(facts)) return null;
  const f = facts.find(x => x.type === type);
  return f ? (f.splitValue || f.value || null) : null;
}

function isValid(item, i) {
  if (!item.id && !item.classifiedId) { console.log(`  ⏭️  Item ${i} — pas d'ID`); return false; }
  if (!item.mainDescription && !item.hardFacts) { console.log(`  ⏭️  Item ${i} — pas de données`); return false; }
  return true;
}

function mapItem(item) {
  const desc = item.mainDescription || {};
  const loc = item.location?.address || {};
  const hf = item.hardFacts || {};
  const facts = hf.facts || [];
  const gallery = item.gallery || {};

  const ville = loc.city || null;
  const cp = loc.zipCode || null;
  const district = loc.district || null;
  const adresse = [district, cp, ville].filter(Boolean).join(', ') || ville || null;

  const prix = extractNum(hf.price?.ariaLabel || hf.price?.value);
  const surface = extractNum(extractFact(facts, 'livingSpace'));
  const nbPieces = extractNum(extractFact(facts, 'numberOfRooms'));
  const nbChambres = extractNum(extractFact(facts, 'numberOfBedrooms'));
  const etage = extractFact(facts, 'numberOfFloors') || null;

  const photos = Array.isArray(gallery.images)
    ? gallery.images.filter(img => img.url && !img.url.includes('logo')).map(img => img.url).slice(0, 8)
    : [];

  // Titre uniforme
  const quartier = district || (cp ? `Paris ${parseInt(cp.slice(3), 10)}e` : ville) || '?';
  const titre = nbPieces && surface ? `T${nbPieces} · ${quartier} · ${surface}m²` : (desc.headline || adresse || '?');

  return {
    titre,
    adresse,
    prix,
    surface,
    nb_pieces: nbPieces,
    nb_chambres: nbChambres || (nbPieces ? nbPieces - 1 : null),
    etage,
    dpe: item.energyClass || null,
    description: desc.description || null,
    photos: photos.length ? photos : null,
    url: item.url || null,
    agence_nom: item.cardProvider?.title || null,
  };
}

async function main() {
  const opts = parseArgs();
  const url = buildUrl(opts);
  console.log('=== SCRAPE SELOGER → TABLE BIENS ===\n');
  console.log(`URL : ${url}`);
  console.log(`Max : ${opts.max}\n`);

  console.log('🔍 Lancement scraper azzouzana...');
  let items = [];
  try {
    const run = await apify.actor(ACTOR_ID).call({
      startUrl: url,
      'Search results page URL': url,
      'Max items to scrape': opts.max,
      maxItems: opts.max,
    }, { timeout: 300 });
    console.log(`✅ Scraper terminé (run: ${run.id})`);
    const ds = await apify.dataset(run.defaultDatasetId).listItems();
    items = ds.items || [];
  } catch (err) {
    console.error('❌ Apify erreur:', err.message);
    process.exit(1);
  }

  console.log(`📦 ${items.length} items récupérés`);
  const valid = items.filter((item, i) => isValid(item, i));
  console.log(`✅ ${valid.length} valides\n`);

  const biens = valid.map(mapItem).filter(b => b.prix && b.prix >= 600000);
  console.log(`🏠 ${biens.length} biens avec prix ≥ 600k\n`);

  if (!biens.length) { console.log('Rien à insérer.'); return; }

  let inserted = 0, updated = 0, skipped = 0;
  for (const bien of biens) {
    try {
      const { data: existing } = await supabase.from('biens').select('id').ilike('adresse', (bien.adresse || '').trim()).maybeSingle();
      if (existing) {
        const upd = {};
        for (const [k, v] of Object.entries(bien)) { if (v != null && k !== 'adresse') upd[k] = v; }
        if (Object.keys(upd).length) { await supabase.from('biens').update(upd).eq('id', existing.id); updated++; }
        else skipped++;
      } else {
        const { error } = await supabase.from('biens').insert(bien);
        if (error) { if (error.code === '23505') { skipped++; continue; } console.error(`  ❌ ${(bien.titre || '?').slice(0, 40)}:`, error.message); skipped++; continue; }
        inserted++;
      }
      const hasPhotos = bien.photos?.length ? '📷' : '';
      const hasDpe = bien.dpe ? `DPE:${bien.dpe}` : '';
      console.log(`  ✅ ${(bien.titre || '?').slice(0, 50)} — ${bien.prix}€ ${hasPhotos} ${hasDpe}`);
    } catch (err) { console.error(`  ❌`, err.message); skipped++; }
  }

  console.log(`\n=== RÉSUMÉ ===`);
  console.log(`  ✅ ${inserted} insérés`);
  console.log(`  📝 ${updated} mis à jour`);
  console.log(`  ⏭️  ${skipped} ignorés`);
}

main().catch(e => { console.error('❌', e.message); process.exit(1); });
