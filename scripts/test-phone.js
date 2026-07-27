/**
 * scripts/test-phone.js — Test de la normalisation E.164 (snapss/phone.js).
 *
 * 1. Cas unitaires (tous les formats d'entrée exigés par la tâche).
 * 2. Avant/après sur les numéros RÉELS des leads (GET /leads, lecture seule) :
 *    node scripts/test-phone.js --live
 */

'use strict';

require('dotenv').config();
const { toE164, waDigits, fmtTelephone } = require('../src/modules/snapss/phone');

const CASES = [
  // [entrée, attendu toE164]
  ['0665329950', '+33665329950'],          // local FR (le cas non cliquable relevé par Arthur)
  ['06 65 32 99 50', '+33665329950'],      // local avec espaces
  ['06.65.32.99.50', '+33665329950'],      // local avec points
  ['0033640878577', '+33640878577'],       // préfixe international 00
  ['+33 6 40 87 85 77', '+33640878577'],   // international avec espaces
  ['+33640878577', '+33640878577'],        // déjà E.164
  ['33640878577', '+33640878577'],         // indicatif sans +
  ['+44 7911 123456', '+447911123456'],    // UK déjà international → conservé
  ['+330626470301', '+33626470301'],       // 0 national resté après l'indicatif
  ['(+33) 07 81 45 40 40', '+33781454040'],// idem, avec parenthèses
  ['+4407482979325', '+447482979325'],     // UK avec 0 national en trop
  ['+0769086265', '+33769086265'],         // + suivi d'un numéro national
  ['658628488', '+33658628488'],           // mobile FR sans le 0 initial
  ['0667903573 / 05 53 51 22 10', '+33667903573'], // deux numéros → le premier
  // BELGIQUE (Arthur 2026-07-27) : national 04 à 10 chiffres = mobile belge → +32.
  // Numéros RÉELS du CRM (relevé base : 0484 56 59 98 "Salon hair cut design", 0474.24.30.86…).
  ['0484 56 59 98', '+32484565998'],       // groupement belge 04XX XX XX XX
  ['0474.24.30.86', '+32474243086'],       // points
  ['0492526541', '+32492526541'],          // compact
  ['+32 486 49 42 17', '+32486494217'],    // déjà +32 → conservé
  ['0032475123456', '+32475123456'],       // préfixe 00 explicite → respecté
  ['+33484565998', '+33484565998'],        // indicatif +33 EXPLICITE → jamais réécrit
  ['0450123456', '+32450123456'],          // ambigu (fixe Annecy possible) → +32 assumé (décision Arthur)
  ['0561234567', '+33561234567'],          // 05 reste FR
  ['+0484650223', '+32484650223'],         // + suivi d'un national belge
  ['', null],                              // vide
  [null, null],                            // null
  [undefined, null],                       // undefined
  ['abc', null],                           // pas un numéro
  ['12345', null],                         // trop court (garde-fou E.164)
  ['123456789012345678', null],            // trop long
];

let ko = 0;
console.log('--- toE164 (cas unitaires) ---');
for (const [inp, want] of CASES) {
  const got = toE164(inp);
  const ok = got === want;
  if (!ok) ko++;
  console.log(`${ok ? 'OK ' : 'KO '} ${JSON.stringify(inp)} → ${JSON.stringify(got)} (attendu ${JSON.stringify(want)})`);
}

// fmtTelephone : repli brut si non normalisable, null si vide
const f1 = fmtTelephone('0665329950') === '+33665329950';
const f2 = fmtTelephone('numero inconnu') === 'numero inconnu';
const f3 = fmtTelephone('   ') === null;
const w1 = waDigits('+33 6 65 29 16 26') === '33665291626';
for (const [name, ok] of [['fmtTelephone E.164', f1], ['fmtTelephone repli brut', f2], ['fmtTelephone vide→null', f3], ['waDigits sans +', w1]]) {
  if (!ok) ko++;
  console.log(`${ok ? 'OK ' : 'KO '} ${name}`);
}

if (ko) { console.error(`\n${ko} cas KO`); process.exit(1); }
console.log('\nTous les cas unitaires passent.');

// --- Avant/après sur les numéros réels (lecture seule) ---
if (process.argv.includes('--live')) {
  (async () => {
    const base = (process.env.SNAPSS_CRM_BASE_URL || '').replace(/\/+$/, '');
    const key = process.env.SNAPSS_CRM_API_KEY;
    if (!base || !key) { console.error('env SNAPSS manquante'); process.exit(1); }
    const res = await fetch(base + '/leads', { headers: { Authorization: 'Bearer ' + key } });
    const leads = await res.json();
    const formats = new Map(); // forme brute → { exemple, apres, n }
    let nonNorm = 0;
    for (const l of leads) {
      if (!l.telephone) continue;
      const shape = String(l.telephone).replace(/\d/g, 'X');
      const apres = toE164(l.telephone);
      if (!apres) nonNorm++;
      if (!formats.has(shape)) formats.set(shape, { exemple: l.telephone, apres, n: 0 });
      formats.get(shape).n++;
    }
    console.log(`\n--- ${leads.length} leads réels, formats de numéros rencontrés ---`);
    for (const [shape, v] of [...formats.entries()].sort((a, b) => b[1].n - a[1].n)) {
      console.log(`${String(v.n).padStart(4)}x  ${shape}  ex: ${v.exemple} → ${v.apres}`);
    }
    console.log(`Non normalisables (affichés bruts): ${nonNorm}`);
  })().catch((e) => { console.error(e); process.exit(1); });
}
