/**
 * scripts/test-statut-detection.js — Vérifie que analyze.js classe le STATUT du vocal.
 *
 * Bug corrigé (juillet 2026) : les rappels convenus après avoir EU le prospect en ligne
 * ("on se rappelle mardi", "il me rappelle en septembre") sortaient en NRP_1 au lieu d'APPELER,
 * car APPELER n'était pas défini dans le prompt. Règle de tri : le prospect a-t-il décroché ?
 * puis RDV_PRIS vs APPELER se joue UNIQUEMENT sur l'heure précise.
 *
 * Usage : node scripts/test-statut-detection.js
 * (appelle Groq — espacement anti-429, retries. Peut prendre plusieurs minutes.)
 */

require('dotenv').config();
const { analyzeTranscript } = require('../src/modules/calls/analyze');

const NOW = new Date('2026-07-12T18:00:00+02:00'); // dimanche 12 juillet 2026
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// date attendue : 'rdv' = rdv_datetime rempli · 'relance' = date_relance rempli · null = aucune
const CASES = [
  // --- Les 5 types demandés ---
  { label: 'RDV pris avec HEURE',        txt: "Alors je l'ai eu, super contact, on a calé un rendez-vous mardi à quatorze heures pour la démo.", statut: 'RDV_PRIS', date: 'rdv' },
  { label: 'Rappel SANS heure',          txt: "Je l'ai eu, il est intéressé mais il doit voir avec son associé, on se rappelle la semaine prochaine.", statut: 'APPELER', date: 'relance' },
  { label: 'Pas répondu',                txt: "Alors lui il a pas répondu, ça a sonné dans le vide, je suis tombé sur la messagerie, je réessaierai plus tard.", statut: 'NRP_1', date: null },
  { label: 'Signé',                      txt: "Ça y est il a signé, on est bon, il prend l'offre à cinquante-neuf euros, c'est un client.", statut: 'GAGNE', date: null },
  { label: 'Pas intéressé',              txt: "Bon lui c'est mort, il est pas du tout intéressé, il m'a dit d'arrêter de le rappeler, il laisse tomber.", statut: 'PERDU', date: null },

  // --- La règle du discriminateur "heure précise" ---
  { label: 'Rappel mardi AVEC heure',    txt: "Je l'ai eu, il est chaud, on se rappelle mardi à onze heures pour finaliser.", statut: 'RDV_PRIS', date: 'rdv' },
  { label: 'Rappel mardi SANS heure',    txt: "Je l'ai eu, il est intéressé, on se rappelle mardi.", statut: 'APPELER', date: 'relance' },

  // --- Les 2 vocaux RÉELS qui buguaient (étaient NRP_1) ---
  { label: 'RÉEL — rappel septembre',    txt: "Il n'est pas trop intéressé, enfin pour l'instant surtout il dit que ce n'est pas le bon moment, il m'appelle d'ici d'ici septembre, peut-être qu'on mettrait ça en place, donc voilà, mais le a appelé en septembre.", statut: 'APPELER', date: 'relance' },
  { label: 'RÉEL — on se rappelle mardi', txt: "Ok, alors je l'ai eu, je l'ai eu là tout de suite. Du coup, il doit parler avec son gérant. Il est très intéressé par le plan à cinquante-neuf et on se rappelle mardi.", statut: 'APPELER', date: 'relance' },

  // --- Edge assumé : "rendez-vous jeudi" SANS heure → APPELER (changement de comportement vs avant) ---
  { label: 'RÉEL — rdv jeudi SANS heure', txt: "Gouttière à côté. Ok alors là je l'ai eu, il est très intéressé par le plan à trente-cinq euros et on s'est fixé un rendez-vous jeudi.", statut: 'APPELER', date: 'relance' },
];

// analyze.js réserve max_tokens 8000 + ~3000 d'input ≈ 11k tokens/appel, sur un budget Groq
// de 12 000 tokens/MINUTE (cf. CONTEXT §10). Donc ~1 appel possible par fenêtre de 60 s : tout
// retry AVANT 60 s retombe dans la même fenêtre saturée → 429. On attend la fenêtre PLEINE.
async function analyzeRetry(utterances) {
  for (let i = 0; i < 4; i++) {
    const a = await analyzeTranscript(utterances, NOW);
    if (a) return a;
    await sleep(65000); // 429 → attendre le reset complet de la fenêtre TPM (60 s + marge)
  }
  return null;
}

(async () => {
  const rows = [];
  for (const c of CASES) {
    const a = await analyzeRetry([{ speaker: 0, transcript: c.txt }]);
    const got = a ? a.statut_detecte : '(échec Groq)';
    const dateGot = a ? (a.rdv_datetime ? `rdv=${a.rdv_datetime}` : (a.date_relance ? `relance=${a.date_relance}` : '—')) : '—';
    const statutOk = got === c.statut;
    const dateOk = !a ? false
      : c.date === 'rdv' ? Boolean(a.rdv_datetime)
      : c.date === 'relance' ? Boolean(a.date_relance)
      : (!a.rdv_datetime && !a.date_relance);
    rows.push({ label: c.label, got, exp: c.statut, statutOk, dateGot, dateOk });
    const mark = statutOk && dateOk ? '✅' : '❌';
    console.log(`${mark} ${c.label.padEnd(26)} attendu=${c.statut.padEnd(9)} obtenu=${got.padEnd(9)} | ${dateGot}`);
    await sleep(63000); // 1 appel/minute max : attendre le reset de la fenêtre TPM avant le cas suivant
  }
  const fails = rows.filter((r) => !(r.statutOk && r.dateOk));
  console.log('\n' + '═'.repeat(70));
  console.log(`RÉSULTAT : ${rows.length - fails.length}/${rows.length} OK`);
  if (fails.length) {
    console.log('ÉCHECS :');
    for (const f of fails) console.log(`  - ${f.label} : statut ${f.statutOk ? 'OK' : `KO (${f.got}≠${f.exp})`}, date ${f.dateOk ? 'OK' : `KO (${f.dateGot})`}`);
  }
  process.exit(fails.length ? 1 : 0);
})();
