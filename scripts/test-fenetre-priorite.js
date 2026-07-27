/**
 * scripts/test-fenetre-priorite.js — Priorité métier-en-fenêtre (Arthur 2026-07-21).
 *
 * Règle : à RANG STATUT ÉGAL, un lead dont le métier a une fenêtre stricte OUVERTE à cet
 * instant (resto, coiffeur, institut, retail, garage par nom) passe devant les leads
 * "journée" (tatoueur/coach/autre/null). L'ordre entre rangs différents ne change JAMAIS.
 * Hors de toute fenêtre active : comportement historique (rang puis created_at).
 *
 * 100 % local (trierFile pure), aucun réseau. Usage : node scripts/test-fenetre-priorite.js
 */

'use strict';

const { trierFile } = require('../src/modules/snapss/trieur');

// Filet anti-handle-qui-traîne (require de trieur → supabase client instancié).
setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 30000).unref();

let n = 0;
let ko = 0;
function check(label, cond) {
  n++;
  if (!cond) { ko++; console.error(`  ✗ ${label}`); }
  else console.log(`  ✓ ${label}`);
}

// Heures murales Paris (juillet = CEST, +02:00)
const A_15H = new Date('2026-07-22T15:00:00+02:00'); // resto (14h-18h) + retail (14h30-16h) OUVERTS ; barber fermé
const A_12H30 = new Date('2026-07-22T12:30:00+02:00'); // AUCUNE fenêtre stricte ouverte
const A_19H = new Date('2026-07-22T19:00:00+02:00');  // barber (18h30-20h) + institut + garage (18h-20h) OUVERTS

let seq = 0;
function lead(statut, metier, extra = {}) {
  seq++;
  return {
    id: `t-${seq}`, snapss_id: `s-${seq}`, nom_entreprise: extra.nom || `Lead ${seq}`,
    statut, metier, rdv_datetime: null, date_relance: null, dernier_appel_at: null,
    created_at: extra.created_at || `2026-0${(seq % 5) + 1}-10T10:00:00Z`,
    ...extra,
  };
}
const ids = (file) => file.map((l) => l.id);

console.log('1. À 15h (fenêtre resto OUVERTE) : NRP_1 resto avant NRP_1 "autre", même plus récent');
{
  const autre = lead('NRP_1', 'autre', { created_at: '2026-01-01T10:00:00Z' }); // plus ancien
  const resto = lead('NRP_1', 'restaurant', { created_at: '2026-06-01T10:00:00Z' }); // plus récent
  const file = trierFile([autre, resto], A_15H);
  check('resto sorti en premier', ids(file)[0] === resto.id && ids(file)[1] === autre.id);
}

console.log('2. À 15h : le rang statut reste MAÎTRE — NRP_1 "autre" avant NRP_2 resto');
{
  const nrp1Autre = lead('NRP_1', 'autre');
  const nrp2Resto = lead('NRP_2', 'restaurant');
  const file = trierFile([nrp2Resto, nrp1Autre], A_15H);
  check('NRP_1 autre devant NRP_2 resto (rang inchangé)', ids(file)[0] === nrp1Autre.id);
}

console.log('2bis. INVARIANT (diagnostic Arthur 2026-07-27) : un NOUVEAU in-window sort TOUJOURS avant un NRP_1 in-window, même métier ou pas');
{
  // Le boost métier-en-fenêtre ne doit JAMAIS faire passer un NRP_1 (rang 4) devant un
  // NOUVEAU (rang 1) — ni le rang 0.5 (réservé aux APPELER à date_relance échue) : un NRP_1
  // portant une date_relance échue reste au rang 4.
  const nvJournee = lead('NOUVEAU', 'autre', { created_at: '2026-01-01T10:00:00Z' });
  const nrp1Resto = lead('NRP_1', 'restaurant', { created_at: '2026-06-01T10:00:00Z' });
  const nrp1Echu = lead('NRP_1', 'restaurant', { date_relance: '2026-07-10' }); // échue → PAS rang 0.5
  const file = trierFile([nrp1Resto, nrp1Echu, nvJournee], A_15H);
  check('NOUVEAU "journée" devant NRP_1 resto en fenêtre (boost jamais inter-rangs)',
    ids(file)[0] === nvJournee.id);
  check('NRP_1 à date_relance échue reste rang 4 (0.5 réservé aux APPELER)',
    ids(file).indexOf(nrp1Echu.id) > ids(file).indexOf(nvJournee.id));
}

console.log('3. À 15h : NOUVEAU resto avant NOUVEAU "autre" (même rang 1)');
{
  const nvAutre = lead('NOUVEAU', 'autre', { created_at: '2026-01-01T10:00:00Z' });
  const nvResto = lead('NOUVEAU', 'restaurant', { created_at: '2026-06-01T10:00:00Z' });
  const file = trierFile([nvAutre, nvResto], A_15H);
  check('NOUVEAU resto en premier', ids(file)[0] === nvResto.id);
}

console.log('4. À 19h : garage DÉTECTÉ PAR NOM (metier autre) avant un "autre" ordinaire, même rang');
{
  const autre = lead('NRP_1', 'autre', { created_at: '2026-01-01T10:00:00Z' });
  const garage = lead('NRP_1', 'autre', { nom: 'Garage Dupont', created_at: '2026-06-01T10:00:00Z' });
  const file = trierFile([autre, garage], A_19H);
  check('garage (fenêtre 18h-20h ouverte) en premier', ids(file)[0] === garage.id);
}

console.log('5. À 12h30 (AUCUNE fenêtre active) : comportement historique — created_at asc');
{
  const vieux = lead('NRP_1', 'autre', { created_at: '2026-01-01T10:00:00Z' });
  const recent = lead('NRP_1', 'coach', { created_at: '2026-06-01T10:00:00Z' });
  const file = trierFile([recent, vieux], A_12H30);
  check('le plus ancien d\'abord (aucun boost)', ids(file)[0] === vieux.id);
  // Un resto à 12h30 est HORS fenêtre → exclu de la file (comportement inchangé)
  const resto = lead('NRP_1', 'restaurant');
  const file2 = trierFile([resto, vieux], A_12H30);
  check('resto hors fenêtre toujours exclu', !ids(file2).includes(resto.id) && ids(file2).includes(vieux.id));
}

console.log('6. À 15h : deux métiers en fenêtre (resto + retail) → départage par created_at, pas entre eux');
{
  const retail = lead('NRP_1', 'retail', { created_at: '2026-01-01T10:00:00Z' });
  const resto = lead('NRP_1', 'restaurant', { created_at: '2026-06-01T10:00:00Z' });
  const file = trierFile([resto, retail], A_15H);
  check('retail (plus ancien) avant resto — pas de hiérarchie entre métiers en fenêtre', ids(file)[0] === retail.id);
}

console.log('7. Sprint FORCÉ (ignorerFenetre) à 12h30 : un resto hors de SA fenêtre n\'est PAS boosté');
{
  const autre = lead('NRP_1', 'autre', { created_at: '2026-01-01T10:00:00Z' });
  const resto = lead('NRP_1', 'restaurant', { created_at: '2026-06-01T10:00:00Z' });
  const file = trierFile([resto, autre], A_12H30, { ignorerFenetre: true });
  check('resto inclus (forcé) mais ordre historique (created_at)', ids(file)[0] === autre.id && ids(file)[1] === resto.id);
}

console.log('8. À 15h : boost aussi à rang égal NRP_2 (pas seulement NRP_1/NOUVEAU)');
{
  const nrp2Autre = lead('NRP_2', 'tatoueur', { created_at: '2026-01-01T10:00:00Z' });
  const nrp2Resto = lead('NRP_2', 'restaurant', { created_at: '2026-06-01T10:00:00Z' });
  const file = trierFile([nrp2Autre, nrp2Resto], A_15H);
  check('NRP_2 resto avant NRP_2 tatoueur', ids(file)[0] === nrp2Resto.id);
}

console.log(`\n${n - ko}/${n} OK${ko ? ` — ${ko} ÉCHEC(S)` : ''}`);
process.exit(ko ? 1 : 0);
