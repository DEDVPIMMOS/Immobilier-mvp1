#!/usr/bin/env node
/**
 * Enrichit les biens dont la description est remplie mais les champs structurés sont NULL.
 * Usage : node src/scripts/enrich-biens-description.js
 */

require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const GROQ_KEY = process.env.GROQ_API_KEY;
if (!GROQ_KEY) { console.error('❌ GROQ_API_KEY manquante'); process.exit(1); }

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function extractFromDescription(description) {
  const clean = description.replace(/<[^>]+>/g, '').slice(0, 1500);
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${GROQ_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'llama-3.1-8b-instant',
      messages: [
        { role: 'system', content: 'Tu es un extracteur de données immobilières. Réponds UNIQUEMENT en JSON valide, aucun texte avant ou après.' },
        { role: 'user', content: `Extrait les informations suivantes de cette description immobilière.\nSi une info est absente, mets null.\n\nDescription : ${clean}\n\nRéponds avec ce JSON exact :\n{"nb_chambres":null,"dpe":null,"etage":null,"ascenseur":null,"parking":null,"balcon":null,"terrasse":null,"cave":null,"exposition":null,"charges_copro":null,"annee_construction":null,"type_bien":null}` }
      ],
      temperature: 0.1,
      max_tokens: 200,
      response_format: { type: 'json_object' },
    }),
  });
  if (!res.ok) throw new Error(`Groq ${res.status}`);
  const data = await res.json();
  return JSON.parse(data.choices[0].message.content);
}

async function main() {
  console.log('=== ENRICHISSEMENT BIENS DEPUIS DESCRIPTION ===\n');

  const { data: biens, error } = await supabase
    .from('biens')
    .select('id, description, nb_chambres, dpe, etage, ascenseur, parking, balcon, terrasse, cave, exposition, charges_copro, annee_construction, type_bien')
    .not('description', 'is', null)
    .is('nb_chambres', null)
    .limit(200);

  if (error) { console.error('❌', error.message); process.exit(1); }
  if (!biens?.length) { console.log('Aucun bien à enrichir.'); return; }

  const total = biens.length;
  console.log(`📦 ${total} biens à enrichir\n`);

  let enriched = 0, failed = 0;

  for (let i = 0; i < biens.length; i++) {
    const bien = biens[i];
    try {
      const extracted = await extractFromDescription(bien.description);
      const update = {};
      const fields = ['nb_chambres', 'dpe', 'etage', 'ascenseur', 'parking', 'balcon', 'terrasse', 'cave', 'exposition', 'charges_copro', 'annee_construction', 'type_bien'];
      for (const f of fields) {
        if (extracted[f] != null && bien[f] == null) {
          update[f] = extracted[f];
        }
      }

      // Sanitize booleans
      var sanitize = function(val) { if (val === 'oui' || val === 'true' || val === true) return true; if (val === 'non' || val === 'false' || val === false) return false; return null; };
      ['ascenseur', 'parking', 'balcon', 'terrasse', 'cave'].forEach(function(f) { if (update[f] !== undefined) update[f] = sanitize(update[f]); if (update[f] === null) delete update[f]; });

      if (Object.keys(update).length) {
        const { error: upErr } = await supabase.from('biens').update(update).eq('id', bien.id);
        if (upErr) { console.log(`  ❌ ${bien.id.slice(0, 8)}: ${upErr.message}`); failed++; }
        else { enriched++; console.log(`  ✅ [${i + 1}/${total}] ${Object.keys(update).join(', ')}`); }
      } else {
        console.log(`  ⏭️  [${i + 1}/${total}] rien à extraire`);
      }
    } catch (err) {
      console.log(`  ❌ [${i + 1}/${total}] ${err.message}`);
      failed++;
    }
    await sleep(200);
  }

  console.log(`\nEnrichis : ${enriched}/${total} biens (${failed} échecs)`);
}

main().catch(e => { console.error('❌', e.message); process.exit(1); });
