/**
 * scripts/test-redaction-command.js — Teste la résolution de lead + génération à la demande
 * sur les DONNÉES RÉELLES (Supabase + API Snapss + Groq). N'envoie RIEN sur WhatsApp.
 * Usage : node scripts/test-redaction-command.js
 */

require('dotenv').config();
const { supabase } = require('../src/shared/supabase');
const { resolveLead, buildDraftReply } = require('../src/modules/snapss/redaction-command');

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
// --resolve-only : ne teste que la résolution de lead (aucun appel Groq)
const resolveOnly = process.argv.includes('--resolve-only');

async function showResolve(titre, nom, entreprise) {
  const r = await resolveLead(nom, entreprise);
  const detail = r.matches.map((p) => `${p.nom_entreprise} (${p.nom_contact || '—'})`).join(' | ');
  console.log(`\n[${titre}] « ${nom} ${entreprise} » → ${r.status}${detail ? ` : ${detail}` : ''}`);
  return r;
}

(async () => {
  // 0. Amorce le snapshot live '__env__' (multi-closer 13/07 : resolveLead est fail-closed sur
  // un snapshot vide — sans cette sync, TOUT résout à none dans un process de test frais).
  const { syncLeads } = require('../src/modules/snapss/sync');
  await syncLeads();

  // 1. Exact, lead AVEC appel analysé (réel : call du 6 juillet) → brouillon recap ancré
  const r1 = await showResolve('EXACT + APPEL', 'Pauline', 'The House of Hair');
  if (r1.status !== 'exact') throw new Error(`attendu exact, obtenu ${r1.status}`);
  if (!resolveOnly) {
    const draft1 = await buildDraftReply('recap', r1.matches[0]);
    console.log(`\n${draft1.reply}\n`);
  }

  // 2. Approximatif : sous-chaîne ("Restaurant du Centre" ⊂ "CAFE RESTAURANT DU CENTRE") → propose, pas de génération
  const r2 = await showResolve('APPROX inclusion', 'Magali', 'Restaurant du Centre');
  if (r2.status === 'none') throw new Error('approx inclusion non détecté');

  // 3. Approximatif : ordre des mots inversé → propose
  await showResolve('APPROX ordre mots', 'Frederic', 'Rouen Unica');

  // 4. Approximatif : typo (« Unika ») → propose
  await showResolve('APPROX typo', 'Frederic', 'Unika Rouen');

  // 5. Ambigu : cherche un doublon réel d'entreprise en base pour provoquer 'multiple'
  const { data: rows } = await supabase.from('prospects').select('nom_entreprise, nom_contact').not('nom_entreprise', 'is', null);
  const bySquash = new Map();
  for (const p of rows || []) {
    const k = String(p.nom_entreprise).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!bySquash.has(k)) bySquash.set(k, []);
    bySquash.get(k).push(p);
  }
  const dupEntry = [...bySquash.entries()].find(([k, l]) => k.length >= 4 && l.length > 1 && l.some((p) => p.nom_contact));
  const dup = dupEntry ? dupEntry[1] : null;
  if (dup) {
    const c = dup.find((p) => p.nom_contact);
    const r5 = await showResolve('AMBIGU (doublon réel)', c.nom_contact, c.nom_entreprise);
    if (r5.status === 'exact') console.log('  (résolu exact malgré le doublon : contacts différents — OK)');
  } else {
    console.log('\n[AMBIGU] Aucun doublon d\'entreprise en base — cas non testable sur données réelles.');
  }

  // 6. Aucun match → refus clair, rien généré
  const r6 = await showResolve('AUCUN', 'Jean', 'Entreprise Fantome Xyz');
  if (r6.status !== 'none') throw new Error(`attendu none, obtenu ${r6.status}`);

  // 7. Exact, lead SANS appel analysé → brouillon promo avec avertissement, sans contexte inventé
  const { data: linked } = await supabase.from('calls').select('prospect_id').not('prospect_id', 'is', null);
  const linkedIds = new Set((linked || []).map((c) => c.prospect_id));
  const { data: candidats } = await supabase
    .from('prospects')
    .select('id, snapss_id, nom_entreprise, nom_contact, secteur')
    .not('nom_contact', 'is', null)
    .limit(200);
  const sansAppel = (candidats || []).find((p) => !linkedIds.has(p.id));
  if (!sansAppel) throw new Error('aucun prospect sans appel trouvé');
  console.log(`\n[SANS APPEL] ${sansAppel.nom_entreprise} (${sansAppel.nom_contact})`);
  if (!resolveOnly) {
    console.log('(pause 65 s — fenêtre tokens/minute Groq…)');
    await pause(65000);
    const draft2 = await buildDraftReply('code_promo', sansAppel);
    console.log(`\n${draft2.reply}\n`);
    if (!draft2.reply.includes('Aucun appel analysé')) throw new Error('avertissement « sans appel » absent');
  }

  console.log('OK : résolution + génération validées sur données réelles.');
  process.exit(0);
})().catch((err) => {
  console.error(`ÉCHEC : ${err.message}`);
  process.exit(1);
});
