#!/usr/bin/env node
/**
 * scripts/enrich-biens.js
 * Enrichit les biens avec données manquantes via :
 * 1. Extraction IA depuis la description (Groq)
 * 2. Fetch photos depuis la page Bienici (og:image)
 * Usage : node scripts/enrich-biens.js
 */

require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const GROQ_KEY = process.env.GROQ_API_KEY;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function extractFromDescription(bien) {
  if (!GROQ_KEY) return null;
  const desc = (bien.description || '').replace(/<br\s*\/?>/gi, '\n').slice(0, 2000);
  const titre = bien.titre || '';
  const adresse = bien.adresse || '';
  if (!desc && !titre) return null;
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${GROQ_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        messages: [
          { role: 'system', content: `Extrais les informations du titre et de la description de cette annonce immobilière. CHERCHE BIEN PARTOUT : le nombre de chambres est souvent mentionné ("2 chambres", "3 ch.", "2 chb"), l'étage aussi ("5e étage", "au 3ème", "RDC", "dernier étage").

RÈGLES :
- Si nb_chambres n'est pas mentionné MAIS nb_pieces est connu : nb_chambres = nb_pieces - 1
- Si étage pas mentionné : null
- Si DPE pas mentionné : null
- Pour parking/ascenseur/balcon : chercher "parking", "stationnement", "garage", "ascenseur", "balcon", "terrasse", "loggia"

Réponds UNIQUEMENT en JSON :
{"nb_chambres":null,"etage":null,"dpe":null,"parking":null,"ascenseur":null,"balcon_terrasse":null}` },
          { role: 'user', content: `Titre : ${titre}\nAdresse : ${adresse}\nNb pièces connu : ${bien.nb_pieces || '?'}\n\nDescription :\n${desc || 'Non disponible'}` }
        ],
        temperature: 0.1, max_tokens: 200,
        response_format: { type: 'json_object' },
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const raw = data.choices?.[0]?.message?.content || '{}';
    return JSON.parse(raw);
  } catch (_) { return null; }
}

async function fetchPageData(url) {
  if (!url) return { photos: [], dpe: null };
  try {
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), 10000);
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' },
      signal: ctrl.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return { photos: [], dpe: null };
    const html = await res.text();

    // Extract photos
    const ogMatch = html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i);
    const photos = [];
    if (ogMatch) photos.push(ogMatch[1]);
    const imgMatches = html.matchAll(/https:\/\/[^"'\s]+\.(?:jpg|jpeg|webp|png)(?:\?[^"'\s]*)?/gi);
    for (const m of imgMatches) {
      if (photos.length >= 5) break;
      const u = m[0];
      if (!photos.includes(u) && !u.includes('logo') && !u.includes('icon') && u.length > 30) photos.push(u);
    }

    // Extract DPE from HTML
    let dpe = null;
    const dpePatterns = [
      /class[e]?\s*[ée]nergi[e]?\s*[:=]\s*([A-G])/i,
      /DPE\s*[:=]\s*([A-G])/i,
      /"energyClass"\s*:\s*"([A-G])"/i,
      /"dpeValue"\s*:\s*"([A-G])"/i,
      /diagnostic.*performance.*([A-G])\b/i,
      /"dpe"\s*:\s*"([A-G])"/i,
    ];
    for (const pat of dpePatterns) {
      const m = html.match(pat);
      if (m) { dpe = m[1].toUpperCase(); break; }
    }

    return { photos: photos.slice(0, 5), dpe };
  } catch (_) { return { photos: [], dpe: null }; }
}

async function main() {
  console.log('=== ENRICHISSEMENT BIENS ===\n');

  const { data: biens } = await supabase
    .from('biens')
    .select('id, titre, adresse, nb_pieces, url, description, nb_chambres, dpe, etage, photos, parking, ascenseur, balcon_terrasse, cave')
    .or('nb_chambres.is.null,dpe.is.null,etage.is.null,parking.is.null');

  if (!biens?.length) { console.log('Aucun bien à enrichir.'); return; }
  console.log(`📦 ${biens.length} biens à enrichir\n`);

  let stats = { chambres: 0, dpe: 0, etage: 0, photos: 0, parking: 0, ascenseur: 0, balcon: 0, cave: 0 };

  for (const bien of biens) {
    const update = {};
    const label = (bien.url || '').slice(0, 50) || bien.id.slice(0, 8);

    // 1. Extract from titre + description via Groq
    if ((bien.description || bien.titre) && (bien.nb_chambres == null || bien.dpe == null || bien.etage == null)) {
      const extracted = await extractFromDescription(bien);
      if (extracted) {
        if (bien.nb_chambres == null && extracted.nb_chambres != null) { update.nb_chambres = extracted.nb_chambres; stats.chambres++; }
        if (bien.etage == null && extracted.etage != null) { update.etage = String(extracted.etage); stats.etage++; }
        if (bien.dpe == null && extracted.dpe != null) { update.dpe = String(extracted.dpe); stats.dpe++; }
        if (bien.parking == null && extracted.parking != null) { update.parking = !!extracted.parking; stats.parking++; }
        if (bien.ascenseur == null && extracted.ascenseur != null) { update.ascenseur = !!extracted.ascenseur; stats.ascenseur++; }
        if (bien.balcon_terrasse == null && extracted.balcon_terrasse != null) { update.balcon_terrasse = !!extracted.balcon_terrasse; stats.balcon++; }
        if (bien.cave == null && extracted.cave != null) { update.cave = !!extracted.cave; stats.cave++; }
      }
      await sleep(500); // Rate limit Groq
    }

    // 2. Fetch photos + DPE from Bienici page
    const photosEmpty = !bien.photos || !bien.photos.length || JSON.stringify(bien.photos) === '[]';
    const needsPageFetch = (photosEmpty || bien.dpe == null) && bien.url && bien.url.includes('bienici');
    if (needsPageFetch) {
      const pageData = await fetchPageData(bien.url);
      if (photosEmpty && pageData.photos.length) { update.photos = pageData.photos; stats.photos++; }
      if (bien.dpe == null && pageData.dpe) { update.dpe = pageData.dpe; stats.dpe++; }
      await sleep(2000); // Rate limit Bienici
    }

    if (Object.keys(update).length) {
      const { error } = await supabase.from('biens').update(update).eq('id', bien.id);
      if (error) console.error(`  ❌ ${label}:`, error.message);
      else console.log(`  ✅ ${label} — ${Object.keys(update).join(', ')}`);
    } else {
      console.log(`  ⏭️  ${label} — rien à enrichir`);
    }
  }

  console.log(`\n=== RÉSUMÉ ===`);
  console.log(`  🛏 Chambres : ${stats.chambres}`);
  console.log(`  ⚡ DPE : ${stats.dpe}`);
  console.log(`  🏢 Étage : ${stats.etage}`);
  console.log(`  📷 Photos : ${stats.photos}`);
  console.log(`  🅿️ Parking : ${stats.parking}`);
  console.log(`  🛗 Ascenseur : ${stats.ascenseur}`);
  console.log(`  🌿 Balcon/terrasse : ${stats.balcon}`);
  console.log(`  📦 Cave : ${stats.cave}`);
}

main().catch(e => { console.error('❌', e.message); process.exit(1); });
