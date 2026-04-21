require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

// API Bienici — zone ID -7444 = Paris intramuros
const BIENICI_API = 'https://www.bienici.com/realEstateAds.json';
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', Accept: 'application/json' };
const PAGE_SIZE = 24;
const TARGET = 60; // vise ~50 après filtrage doublons
const MAX_BIENS = 50;

async function fetchPage(page) {
  const filters = {
    zoneIdsByTypes: { zoneIds: ['-7444'] },
    propertyType: ['flat'],
    filterType: 'buy',
    minPrice: 600000,
    maxPrice: 3000000,
    page,
    resultsPerPage: PAGE_SIZE,
    sortBy: 'publicationDate',
    sortOrder: 'desc',
    onTheMarket: [true],
  };
  const url = BIENICI_API + '?filters=' + encodeURIComponent(JSON.stringify(filters));
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Bienici API HTTP ${res.status}`);
  const data = await res.json();
  return data.realEstateAds || [];
}

async function fetchAll() {
  console.log('🔍 [1/3] Appel API Bienici — Paris 75 achat appartement 600k-3M...');
  const all = [];
  let page = 1;
  while (all.length < TARGET) {
    process.stdout.write(`   Page ${page}... `);
    const items = await fetchPage(page);
    if (!items.length) break;
    all.push(...items);
    console.log(`${items.length} annonces (total: ${all.length})`);
    page++;
    if (page > 1) await new Promise(r => setTimeout(r, 1000)); // 1s entre pages
  }
  return all;
}

// Traduction type_bien Bienici → français
const TYPE_BIEN_MAP = { flat: 'appartement', house: 'maison', parking: 'parking', land: 'terrain', office: 'bureau', loft: 'loft', duplex: 'duplex', studio: 'studio' };

function mapToRow(a) {
  const quartier = a.district?.libelle || a.district?.name || a.city || '';
  const cp = a.postalCode || a.district?.postal_code || '';
  const adresse = `${quartier} ${cp}`.trim() || 'Paris';

  const photos_urls = (a.photos || []).map(p => p.url || p.url_photo).filter(Boolean).slice(0, 10);

  return {
    adresse,
    prix: a.price ?? null,
    surface: a.surfaceArea ? Math.round(a.surfaceArea) : null,
    nb_pieces: a.roomsQuantity ?? null,
    nb_chambres: a.bedroomsQuantity ?? a.rooms ?? a.chambres ?? null,
    dpe: a.energyClassification ?? a.dpe ?? a.energy ?? null,
    etage: a.floor != null ? a.floor : (a.floorNumber ?? a.etage ?? null),
    nb_etages_immeuble: a.floorQuantity ?? a.totalFloors ?? a.nbEtages ?? null,
    ascenseur: a.hasElevator ?? a.elevator ?? a.ascenseur ?? false,
    balcon: a.hasBalcony ?? a.balcony ?? false,
    terrasse: a.hasTerrace ?? a.terrace ?? false,
    cave: a.hasCellar ?? a.cellar ?? a.cave ?? false,
    parking: a.hasParking ?? a.parking ?? (a.parkingQuantity > 0) ?? false,
    exposition: a.exposition ?? a.orientation ?? a.exposure ?? null,
    charges_copro: a.annualCondominiumFees ? Math.round(a.annualCondominiumFees / 12) : (a.charges ?? a.monthlyCharges ?? a.condominiumFees ?? null),
    annee_construction: a.constructionYear ?? a.yearBuilt ?? null,
    type_bien: TYPE_BIEN_MAP[a.propertyType] || TYPE_BIEN_MAP[a.propertyType?.toLowerCase()] || 'appartement',
    statut_mandat: a.isExclusiveSaleMandate === true ? 'exclusif' : (a.isExclusiveSaleMandate === false ? 'simple' : null),
    photos_urls: photos_urls.length ? photos_urls : null,
    url: a.url || a.link || a.adUrl || `https://www.bienici.com/annonce/${a.id}`,
    source_id: String(a.id || a.reference || ''),
    description: [
      a.title || '',
      a.description ? a.description.replace(/<[^>]+>/g, '').slice(0, 800) : '',
    ].filter(Boolean).join('\n').slice(0, 2000) || null,
    _meta: { dpe: a.energyClassification, photos: photos_urls },
  };
}

async function insertAll(rows) {
  let inserted = 0, updated = 0, skipped = 0, failed = 0;
  for (const row of rows) {
    const { _meta, ...payload } = row;
    if (!payload.source_id) { skipped++; continue; }
    // Upsert on source_id to avoid duplicates
    const { data: existing } = await supabase.from('biens').select('id').eq('source_id', payload.source_id).maybeSingle();
    let error;
    if (existing) {
      const upd = {};
      for (const [k, v] of Object.entries(payload)) { if (v != null && k !== 'adresse' && k !== 'source_id') upd[k] = v; }
      ({ error } = await supabase.from('biens').update(upd).eq('id', existing.id));
      if (!error) { updated++; continue; }
    } else {
      ({ error } = await supabase.from('biens').insert(payload));
    }
    if (!error) {
      inserted++;
      console.log(`   ✅ ${payload.adresse} — ${payload.prix?.toLocaleString()}€ · ${payload.surface}m² · ${payload.nb_pieces}p | DPE:${_meta.dpe || '?'} | ${_meta.photos.length} 📷`);
    } else if (error.code === '23505') {
      skipped++;
    } else {
      console.log(`   ⚠️  ${payload.adresse}: ${error.message}`);
      failed++;
    }
  }
  return { inserted, updated, skipped, failed };
}

async function main() {
  const raw = await fetchAll();
  console.log(`   📦 ${raw.length} annonces brutes`);

  console.log('\n🗂️  [2/3] Filtrage et mapping...');
  const seen = new Set();
  const rows = [];
  for (const a of raw) {
    if (!a.price || a.price < 600000) continue;
    if (!a.surfaceArea || a.surfaceArea < 20) continue;
    if (!a.roomsQuantity) continue;
    if (!a.postalCode?.startsWith('75')) continue; // Paris intramuros strict
    const row = mapToRow(a);
    if (!seen.has(a.id)) { seen.add(a.id); rows.push(row); }
  }
  console.log(`   ${rows.length} biens valides après filtrage`);
  if (!rows.length) { console.error('❌ Aucun bien valide'); process.exit(1); }
  const biens = rows.slice(0, MAX_BIENS);
  console.log(`   ${biens.length} biens retenus (max ${MAX_BIENS})`);

  console.log('\n💾 [3/3] Insertion Supabase `biens`...');
  const { inserted, updated, skipped, failed } = await insertAll(biens);

  console.log('\n📊 RÉSUMÉ');
  console.log(`   ✅ Insérés  : ${inserted}`);
  console.log(`   📝 Mis à jour : ${updated}`);
  console.log(`   ⏩ Doublons : ${skipped}`);
  console.log(`   ❌ Échecs   : ${failed}`);
  console.log(`   📦 Traités  : ${rows.length} | Bruts API : ${raw.length}`);
}

main().catch(e => { console.error('❌ Fatal:', e.message); process.exit(1); });
