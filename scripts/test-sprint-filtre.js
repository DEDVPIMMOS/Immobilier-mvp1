/**
 * scripts/test-sprint-filtre.js — Sprints filtrés « go [N] [filtre] » (snapss/sprint-filtre.js).
 *
 * 1. Unitaires : parsing de la commande, matching des filtres, fenêtres levées en mode forcé.
 * 2. --live : files réelles filtrées (resto / nrp1 / cb / garage) à l'instant courant ET à un
 *    horaire hors fenêtre (12h40 Paris) pour montrer l'avertissement + le forçage.
 */

'use strict';

require('dotenv').config();
const { parseGo, matchLead, filtrerFile, filtreParKey, fenetresLabel } = require('../src/modules/snapss/sprint-filtre');
const { trierFile } = require('../src/modules/snapss/trieur');

let ko = 0;
const check = (nom, ok, detail) => { if (!ok) ko++; console.log(`${ok ? 'OK ' : 'KO '} ${nom}${detail ? ` (${detail})` : ''}`); };

console.log('--- parseGo ---');
let p = parseGo('go 15 resto');
check('go 15 resto', p && p.n === 15 && p.filtre && p.filtre.key === 'restaurant');
p = parseGo('go resto 15');
check('go resto 15 (ordre inverse)', p && p.n === 15 && p.filtre && p.filtre.key === 'restaurant');
p = parseGo('go nrp1');
check('go nrp1 (sans nombre)', p && p.n === null && p.filtre && p.filtre.key === 'nrp1');
p = parseGo('go 25');
check('go 25 (sans filtre)', p && p.n === 25 && !p.filtre);
p = parseGo('go');
check('go nu', p && p.n === null && !p.filtre && !p.motInconnu);
p = parseGo('go 10 cb');
check('go 10 cb', p && p.filtre && p.filtre.key === 'cb');
p = parseGo('GO 20 Barber !');
check('casse + ponctuation + alias barber', p && p.n === 20 && p.filtre && p.filtre.key === 'coiffeur');
p = parseGo('go 5 xyz');
check('filtre inconnu signalé', p && p.motInconnu === 'xyz');
check('gomme les prix ≠ go', parseGo('gomme les prix') === null);
check('texte quelconque ≠ go', parseGo('bonjour immos') === null);

console.log('\n--- matchLead / filtrerFile ---');
const mk = (id, statut, metier, extra = {}) => ({ id, statut, metier, nom_entreprise: id, created_at: '2026-06-01', ...extra });
const F = (k) => filtreParKey(k);
check('resto matche metier restaurant', matchLead(mk('a', 'NRP_1', 'restaurant'), F('restaurant')));
check('resto rejette coiffeur', !matchLead(mk('b', 'NRP_1', 'coiffeur'), F('restaurant')));
check('RDV_PRIS passe TOUT filtre (Q5b)', matchLead(mk('c', 'RDV_PRIS', 'coiffeur', { rdv_datetime: '2026-07-16T15:00' }), F('restaurant')));
check('A_CLOSER avec rdv passe aussi', matchLead(mk('d', 'A_CLOSER', 'coiffeur', { rdv_datetime: '2026-07-16T15:00' }), F('restaurant')));
check('garage détecté par nom (metier autre)', matchLead(mk('Garage Dupont Auto', 'NRP_2', 'autre'), F('garage')));
check('garage rejette un resto', !matchLead(mk('Pizzeria Bella', 'NRP_2', 'restaurant'), F('garage')));
check('nrp1 matche NRP_1 seul', matchLead(mk('e', 'NRP_1', null), F('nrp1')) && !matchLead(mk('f', 'NRP_2', null), F('nrp1')));
check('nrp groupe les 3', ['NRP_1', 'NRP_2', 'NRP_3'].every((s) => matchLead(mk('g', s, null), F('nrp'))));
check('cb matche le segment', matchLead(mk('h', 'NOUVEAU', null, { segment: 'Gratuit + carte' }), F('cb')) && !matchLead(mk('i', 'NOUVEAU', null, { segment: 'Abandon' }), F('cb')));
check('fenetresLabel resto', fenetresLabel(F('restaurant')) === '10h-11h15 et 14h-18h', fenetresLabel(F('restaurant')));
check('fenetresLabel garage', fenetresLabel(F('garage')) === '18h-20h');
check('fenetresLabel nrp1 (pas de fenêtre propre)', fenetresLabel(F('nrp1')) === null);

console.log('\n--- fenêtres levées en mode forcé (trierFile opts.ignorerFenetre) ---');
// Mercredi 2026-07-15 12h40 Paris (10h40 UTC) : fenêtre resto FERMÉE (10h-11h15 / 14h-18h).
const nowHors = new Date('2026-07-15T10:40:00Z');
const leadsResto = [mk('R1', 'NRP_1', 'restaurant'), mk('R2', 'APPELER', 'restaurant'), mk('C1', 'NRP_1', 'coiffeur')];
const fileNormale = filtrerFile(trierFile(leadsResto, nowHors), F('restaurant'));
const fileForcee = filtrerFile(trierFile(leadsResto, nowHors, { ignorerFenetre: true }), F('restaurant'));
check('12h40 : file resto vide (fenêtre)', fileNormale.length === 0);
check('12h40 forcé : les restos ressortent, tri conservé', fileForcee.length === 2 && fileForcee[0].id === 'R1', fileForcee.map((l) => l.id).join(','));
check('forcé ne fait pas entrer le coiffeur dans le filtre resto', !fileForcee.some((l) => l.id === 'C1'));

if (ko) { console.error(`\n${ko} cas KO`); process.exit(1); }
console.log('\nUnitaires OK.');

if (!process.argv.includes('--live')) process.exit(0);

// --- LIVE : files réelles filtrées (lecture seule) ---
(async () => {
  const base = (process.env.SNAPSS_CRM_BASE_URL || '').replace(/\/+$/, '');
  const key = process.env.SNAPSS_CRM_API_KEY;
  const res = await fetch(base + '/leads', { headers: { Authorization: 'Bearer ' + key } });
  const raws = await res.json();
  const leads = raws.map((r) => ({
    id: r.id, snapss_id: r.id, nom_entreprise: r.entreprise, nom_contact: r.nom,
    statut: r.statut, metier: r.metier, segment: r.segment, rdv_datetime: r.rdvAt || null,
    date_relance: null, dernier_appel_at: null, date_dernier_suivi_gagne: null, created_at: r.createdAt,
  }));
  const now = new Date();
  const file = trierFile(leads, now);
  console.log(`\n--- LIVE ${now.toISOString()} : file complète = ${file.length} leads ---`);
  for (const k of ['restaurant', 'coiffeur', 'nrp1', 'cb', 'garage', 'gagne']) {
    const f = F(k);
    const ff = filtrerFile(file, f);
    const top = ff.slice(0, 5).map((l) => `[${l.statut}] ${l.nom_entreprise}`).join(' · ');
    console.log(`go 10 ${k.padEnd(10)} → ${String(ff.length).padStart(3)} leads | top: ${top || '(vide)'}`);
  }
  // Simulation hors fenêtre : 12h40 Paris aujourd'hui
  const hors = new Date(); hors.setUTCHours(10, 40, 0, 0);
  const fNorm = filtrerFile(trierFile(leads, hors), F('restaurant'));
  const fForce = filtrerFile(trierFile(leads, hors, { ignorerFenetre: true }), F('restaurant'));
  console.log(`\nSimulation « go 10 resto » à 12h40 Paris : file normale = ${fNorm.length} (hors RDV dus), forcée = ${fForce.length}`);
  console.log(`→ message d'avertissement attendu : « ${fForce.length} leads restos dispo, mais hors créneau (fenêtre : ${fenetresLabel(F('restaurant'))}). Réponds "forcer" ou "non". »`);
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
