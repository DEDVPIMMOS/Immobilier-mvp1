#!/usr/bin/env node
/**
 * scripts/scrape-seloger.js
 * Scrape SeLoger via Apify → biens_externes + embeddings OpenAI
 * Usage :
 *   node scripts/scrape-seloger.js --url "https://www.seloger.com/..." --max 50
 *   node scripts/scrape-seloger.js --ville Paris --prix-min 600000 --prix-max 1500000 --max 50
 *   node scripts/scrape-seloger.js --ville Paris --prix-min 600000 --max 30 --loop
 */

require('dotenv').config();
const { ApifyClient } = require('apify-client');
const { createClient } = require('@supabase/supabase-js');

const APIFY_KEY = process.env.APIFY_API_KEY;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const OPENAI_KEY = process.env.OPENAI_API_KEY;

if (!APIFY_KEY) { console.error('❌ APIFY_API_KEY manquante'); process.exit(1); }
if (!SUPABASE_URL || !SUPABASE_KEY) { console.error('❌ SUPABASE vars manquantes'); process.exit(1); }

const apify = new ApifyClient({ token: APIFY_KEY });
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
const ACTOR_ID = 'joyouscam35875/france-real-estate-scraper';
const LOOP_WAIT_MS = 35 * 60 * 1000;
const LOOP_VARIATIONS = [
  { label: 'Paris 600k-900k', prixMin: 600000, prixMax: 900000 },
  { label: 'Paris 900k-1.5M', prixMin: 900000, prixMax: 1500000 },
  { label: 'Paris 1.5M+', prixMin: 1500000 },
  { label: 'Paris 600k-1.5M large', prixMin: 600000, prixMax: 1500000 },
];

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = { max: 30, loop: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--url') opts.url = args[++i];
    if (args[i] === '--ville') opts.ville = args[++i];
    if (args[i] === '--prix-min') opts.prixMin = parseInt(args[++i], 10);
    if (args[i] === '--prix-max') opts.prixMax = parseInt(args[++i], 10);
    if (args[i] === '--max') opts.max = parseInt(args[++i], 10);
    if (args[i] === '--loop') opts.loop = true;
  }
  return opts;
}

function buildSearchUrl(opts) {
  if (opts.url) return opts.url;
  const ville = (opts.ville || 'paris').toLowerCase();
  const pMin = opts.prixMin || '';
  const pMax = opts.prixMax || '';
  const priceRange = pMin || pMax ? `/${pMin}-${pMax}` : '';
  return `https://www.bienici.com/recherche/achat/${ville}${priceRange}/appartement`;

}

function extractNumber(str) {
  if (!str) return null;
  const m = String(str).replace(/\s/g, '').match(/[\d]+/);
  return m ? parseInt(m[0], 10) || null : null;
}

function extractFact(facts, type) {
  if (!Array.isArray(facts)) return null;
  const f = facts.find(x => x.type === type);
  if (!f) return null;
  return f.splitValue || f.value || null;
}

function isValidItem(item, idx) {
  if (!item.title && !item.price && !item.url) { console.log(`  ⏭️  Item ${idx} ignoré — données incomplètes`); return false; }
  return true;
}

function mapAnnonce(item) {
  // Format joyouscam35875/france-real-estate-scraper : champs plats
  const sourceId = item.url || item.title || String(Math.random());
  // Extraire ville et quartier depuis location ("Paris 4e") ou title
  const locParts = (item.location || '').match(/^(.*?)(\d+e?)$/);
  const ville = locParts ? locParts[1].trim() : (item.location || null);
  const quartier = locParts ? locParts[2].trim() + ' arrondissement' : null;

  return {
    source: item.source || 'bienici',
    source_id: sourceId.slice(0, 250),
    url: item.url || null,
    titre: item.title || null,
    description: item.description || null,
    adresse: item.title || item.location || null,
    ville,
    code_postal: item.postalCode || null,
    quartier,
    prix: item.price || null,
    prix_m2: item.pricePerSqm ? Math.round(item.pricePerSqm) : null,
    surface: item.surface ? Math.round(item.surface) : null,
    nb_pieces: item.rooms || null,
    nb_chambres: item.bedrooms || null,
    etage: null,
    dpe: item.dpe || null,
    photos: Array.isArray(item.photos) ? item.photos.slice(0, 10) : [],
    agence_nom: item.agency || null,
    type_bien: 'appartement',
    raw_data: item,
  };
}

function buildEmbeddingText(b) {
  return [
    `${b.type_bien || 'Appartement'} ${b.nb_pieces || '?'} pièces`,
    b.nb_chambres ? `${b.nb_chambres} chambres` : '',
    b.surface ? `${b.surface}m²` : '',
    `à ${b.ville || ''} ${b.quartier || ''} ${b.code_postal || ''}`.trim(),
    b.prix ? `Prix ${b.prix}€` : '',
    b.prix_m2 ? `(${b.prix_m2}€/m²)` : '',
    b.etage ? `Étage ${b.etage}` : '',
    b.dpe ? `DPE ${b.dpe}` : '',
    b.description ? b.description.slice(0, 500) : '',
  ].filter(Boolean).join('. ');
}

async function generateEmbeddings(biens) {
  if (!OPENAI_KEY) { console.warn('⚠️ OPENAI_API_KEY absente — embeddings skippés'); return; }
  const texts = biens.map(buildEmbeddingText);
  if (!texts.length) return;
  console.log(`🧠 Génération embeddings pour ${texts.length} biens...`);
  try {
    const res = await fetch('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPENAI_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'text-embedding-3-small', input: texts.map(t => t.slice(0, 8000)) }),
    });
    if (!res.ok) throw new Error(`OpenAI ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    const embeddings = data.data.sort((a, b) => a.index - b.index).map(d => d.embedding);
    biens.forEach((b, i) => { b.embedding = `[${embeddings[i].join(',')}]`; });
    console.log(`✅ ${embeddings.length} embeddings générés`);
  } catch (err) {
    console.error('❌ Embeddings échoués:', err.message);
  }
}

async function upsertBiens(biens) {
  let inserted = 0, updated = 0, skipped = 0;
  for (const bien of biens) {
    try {
      const { raw_data, ...payload } = bien;
      payload.raw_data = raw_data;
      payload.updated_at = new Date().toISOString();
      const { error } = await supabase.from('biens_externes').upsert(payload, { onConflict: 'source,source_id' });
      if (error) { console.error(`  ❌ ${bien.titre || bien.adresse || '?'}:`, error.message); skipped++; }
      else { inserted++; console.log(`  ✅ ${bien.adresse || bien.titre || '?'} — ${bien.prix ? bien.prix + '€' : '?'} · ${bien.surface || '?'}m²`); }
    } catch (err) { console.error(`  ❌ Exception:`, err.message); skipped++; }
  }
  return { inserted, updated, skipped };
}

async function runOnce(opts, runNum) {
  const now = new Date();
  const timeStr = now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  let runOpts = { ...opts };
  if (opts.loop && runNum > 1) {
    const variation = LOOP_VARIATIONS[(runNum - 2) % LOOP_VARIATIONS.length];
    runOpts = { ...opts, ...variation };
    delete runOpts.url;
    console.log(`\n[${timeStr}] Run #${runNum} — ${variation.label}`);
  } else {
    console.log(`\n[${timeStr}] Run #${runNum}`);
  }

  const searchUrl = buildSearchUrl(runOpts);
  console.log(`URL : ${searchUrl}`);
  console.log(`Max : ${runOpts.max} annonces\n`);

  let items = [];
  try {
    const run = await apify.actor(ACTOR_ID).call({
      searchUrl: searchUrl,
      location: runOpts.ville || 'Paris',
      maxResults: runOpts.max,
      propertyType: 'apartment',
      transactionType: 'buy',
      minPrice: runOpts.prixMin || undefined,
      maxPrice: runOpts.prixMax || undefined,
    }, { timeout: 300 });
    console.log(`✅ Scraper terminé (run: ${run.id})`);
    const ds = await apify.dataset(run.defaultDatasetId).listItems();
    items = ds.items || [];
  } catch (err) {
    console.error('❌ Apify erreur:', err.message);
    if (!opts.loop) process.exit(1);
    return { total: 0, valid: 0, inserted: 0, skipped: 0, embeddings: 0 };
  }

  console.log(`📦 ${items.length} annonces récupérées`);
  const valid = items.filter((item, i) => isValidItem(item, i));
  console.log(`✅ ${valid.length} valides (${items.length - valid.length} filtrées)\n`);

  if (!valid.length) return { total: items.length, valid: 0, inserted: 0, skipped: 0, embeddings: 0 };

  const biens = valid.map(mapAnnonce).filter(b => b.source_id);
  await generateEmbeddings(biens);
  const result = await upsertBiens(biens);
  const nbEmb = biens.filter(b => b.embedding).length;

  console.log(`\n[OK] ${items.length} récupérées, ${items.length - valid.length} filtrées, ${result.inserted} insérées, ${nbEmb} embeddings`);
  return { total: items.length, valid: valid.length, inserted: result.inserted, skipped: result.skipped, embeddings: nbEmb };
}

async function main() {
  const opts = parseArgs();

  if (!opts.loop) {
    console.log('=== SCRAPE SELOGER ===');
    await runOnce(opts, 1);
    return;
  }

  console.log('=== SCRAPE SELOGER — MODE BOUCLE ===');
  console.log(`Intervalle : 35 min | Variations : ${LOOP_VARIATIONS.length} configs`);
  console.log('Ctrl+C pour arrêter\n');

  // Nettoyer artefacts
  try {
    const { data: cleaned } = await supabase.from('biens_externes').delete().is('titre', null).is('prix', null).select('id');
    if (cleaned?.length) console.log(`🧹 ${cleaned.length} artefacts nettoyés\n`);
  } catch (_) {}

  let runNum = 1;
  while (true) {
    await runOnce(opts, runNum);
    runNum++;
    const nextRun = new Date(Date.now() + LOOP_WAIT_MS);
    console.log(`\n⏳ Prochain run dans 35 min (à ${nextRun.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })})...\n`);
    await new Promise(resolve => setTimeout(resolve, LOOP_WAIT_MS));
  }
}

main();
