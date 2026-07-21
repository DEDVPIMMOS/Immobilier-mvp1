/**
 * test-rdv-du.js — Bug RDV_PRIS « date ignorée » (2026-07-21).
 *
 * Vérifie que rdvDu compare le TIMESTAMP COMPLET (jour + heure, epoch absolu) et non l'heure
 * seule / une chaîne brute, sur les DEUX formats de rdv_datetime (UTC-ISO venu de `rdvAt`,
 * naïf heure de Paris dicté au vocal). Rejoue les deux cas réels de prod (El Jawariya,
 * Meca auto clean 01). Aucun réseau. Sortie : process.exit explicite (handles Windows).
 */

'use strict';

const { trierFile, rdvDu } = require('../src/modules/snapss/trieur');
const { fmtRdvJourHeure } = require('../src/modules/snapss/rdv-time');

let fails = 0;
function check(label, cond) {
  console.log(`${cond ? '✅' : '❌'} ${label}`);
  if (!cond) fails++;
}

// "now" de référence : 2026-07-21 18:18 heure de Paris (été, UTC+2) = 16:18Z.
const NOW = new Date('2026-07-21T16:18:00Z');
const lead = (rdv, extra = {}) => ({
  id: 'x', statut: 'RDV_PRIS', nom_entreprise: 'Test', metier: 'retail',
  rdv_datetime: rdv, created_at: '2026-07-01T00:00:00Z', ...extra,
});
const dansFile = (l) => trierFile([l], NOW).some((x) => x.id === l.id);

console.log('--- rdvDu : timestamp complet (jour + heure) ---');
// 1. RDV DEMAIN à la même heure que maintenant → PAS dû, absent du sprint.
check('demain 18h18 Paris (naïf) → pas dû', !rdvDu(lead('2026-07-22T18:18'), NOW));
check('demain 18h18 Paris (UTC) → pas dû', !rdvDu(lead('2026-07-22T16:18:00+00:00'), NOW));
check('demain même heure → absent du sprint', !dansFile(lead('2026-07-22T18:18')));
// 2. RDV aujourd'hui, heure passée → dû, interruption en tête.
check("aujourd'hui 10h23 Paris (passé) → dû", rdvDu(lead('2026-07-21T10:23'), NOW));
check("aujourd'hui passé → présent (interruption)", dansFile(lead('2026-07-21T10:23')));
// 3. RDV aujourd'hui, heure future → pas dû, absent (comportement conservé).
check("aujourd'hui 19h30 Paris (futur) → pas dû", !rdvDu(lead('2026-07-21T19:30'), NOW));
check("aujourd'hui futur → absent", !dansFile(lead('2026-07-21T19:30')));
// 4. RDV hier, jamais traité → dû, reste épinglé en tête (comportement conservé).
check('hier 13h → dû (épinglé)', rdvDu(lead('2026-07-20T13:00'), NOW));
check('hier → présent en tête', trierFile([lead('2026-07-20T13:00')], NOW)[0] !== undefined);

console.log('--- format UTC : plus de lecture « UTC comme heure de Paris » ---');
// RDV aujourd'hui 19h Paris stocké en UTC (17:00Z). L'ancien slice(0,16) le déclarait dû dès
// 17h00 Paris (2 h trop tôt). Maintenant : pas dû à 18h18, dû à 19h01.
check('19h Paris (17:00Z) pas dû à 18h18', !rdvDu(lead('2026-07-21T17:00:00+00:00'), NOW));
check('19h Paris (17:00Z) dû à 19h01', rdvDu(lead('2026-07-21T17:00:00+00:00'), new Date('2026-07-21T17:01:00Z')));
// Pire cas ancien code : RDV demain 00h30 Paris = 22:30Z LA VEILLE → sortait un jour trop tôt.
check('demain 0h30 Paris (22:30Z ce soir) → pas dû ce soir', !rdvDu(lead('2026-07-21T22:30:00+00:00'), new Date('2026-07-21T20:00:00Z')));

console.log('--- cas réels de prod ---');
// El Jawariya (Ilias) : rdvAt final = 2026-07-21T08:23:00+00:00 (= 21/07 10h23 Paris).
// Le 20/07 à 18h18 (incident) : RDV demain → ne doit PAS être dû.
const elJawariya = lead('2026-07-21T08:23:00+00:00');
const soir20 = new Date('2026-07-20T16:18:00Z'); // 20/07 18h18 Paris
check('El Jawariya : RDV 21/07 10h23 pas dû le 20/07 à 18h18', !rdvDu(elJawariya, soir20));
check('El Jawariya : absent du sprint du 20/07 soir', !trierFile([elJawariya], soir20).length);
check('El Jawariya : dû le 21/07 à 10h24', rdvDu(elJawariya, new Date('2026-07-21T08:24:00Z')));
// Meca auto clean 01 : rdvAt = 2026-07-17T11:00:00+00:00 (= 17/07 13h Paris), note « RDV demain
// à 13h00 » posée le 16/07. Le 16/07 (jour de la note) : pas dû. Le 17/07 11h30 Paris (fenêtre
// où l'ancien code UTC-comme-Paris le sortait 2 h trop tôt) : pas dû. Le 17/07 13h01 : dû.
const meca = lead('2026-07-17T11:00:00+00:00');
check('Meca auto : pas dû le 16/07 (jour de la note)', !rdvDu(meca, new Date('2026-07-16T15:00:00Z')));
check('Meca auto : pas dû le 17/07 à 11h30 Paris (ex-bug 2h trop tôt)', !rdvDu(meca, new Date('2026-07-17T09:30:00Z')));
check('Meca auto : dû le 17/07 à 13h01 Paris', rdvDu(meca, new Date('2026-07-17T11:01:00Z')));

console.log('--- tri des interruptions (formats mélangés) ---');
const a = lead('2026-07-21T08:00'); a.id = 'naif8h';                    // 8h Paris naïf
const b = lead('2026-07-21T05:30:00+00:00'); b.id = 'utc730';           // 7h30 Paris en UTC
const ordre = trierFile([a, b], NOW).map((l) => l.id);
check('interruptions triées par epoch (7h30 UTC avant 8h naïf)', ordre.join(',') === 'utc730,naif8h');

console.log('--- affichage fmtRdvJourHeure ---');
check("aujourd'hui → « 10h23 »", fmtRdvJourHeure('2026-07-21T08:23:00+00:00', NOW) === '10h23');
check('demain → « demain 10h23 »', fmtRdvJourHeure('2026-07-22T08:23:00+00:00', NOW) === 'demain 10h23');
check('après-demain → « 23/07 10h23 »', fmtRdvJourHeure('2026-07-23T08:23:00+00:00', NOW) === '23/07 10h23');
check('jour passé → « du 17/07 13h (en retard) »', fmtRdvJourHeure('2026-07-17T11:00:00+00:00', NOW) === 'du 17/07 13h (en retard)');
check('invalide → null', fmtRdvJourHeure('n/a', NOW) === null);

console.log(fails ? `\n${fails} ÉCHEC(S)` : '\nTOUS LES TESTS PASSENT');
process.exit(fails ? 1 : 0);
