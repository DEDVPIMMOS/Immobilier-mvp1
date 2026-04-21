#!/usr/bin/env node
/**
 * seed-demo.js — Seed Supabase démo Vasseur Immobilier Paris 14e
 *
 * Usage : node seed-demo.js
 * Dépendances : npm install @supabase/supabase-js @faker-js/faker uuid dotenv bcrypt
 *
 * Idempotent : relancer le script met à jour les mêmes 100 acquéreurs
 * (namespace email acq-001@vasseur-demo.fr) et les mêmes 20 biens.
 */

require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { faker: fakerModule } = require('@faker-js/faker');
const { v4: uuid } = require('uuid');
const bcrypt = require('bcrypt');

const faker = fakerModule;
faker.seed(42); // déterministe

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('✗ SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY manquants dans .env');
  process.exit(1);
}
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

// ============================================================================
// DONNÉES STATIQUES
// ============================================================================

const AGENCY_NAME = 'Vasseur Immobilier';

const ADRESSES_14E = [
  '12 Rue Daguerre, 75014 Paris',
  '85 Avenue du Maine, 75014 Paris',
  '7 Rue de la Gaîté, 75014 Paris',
  '124 Boulevard Brune, 75014 Paris',
  '23 Rue Froidevaux, 75014 Paris',
  '41 Avenue René Coty, 75014 Paris',
  '18 Rue Boulard, 75014 Paris',
  '92 Rue Didot, 75014 Paris',
  '67 Rue Raymond Losserand, 75014 Paris',
  '156 Rue d\'Alésia, 75014 Paris',
  '34 Boulevard Jourdan, 75014 Paris',
  '9 Rue Mouton-Duvernet, 75014 Paris',
  '3 Villa Adrienne, 75014 Paris',
  '28 Rue Beaunier, 75014 Paris',
  '47 Rue des Plantes, 75014 Paris',
  '15 Rue du Château, 75014 Paris',
  '52 Rue Hippolyte-Maindron, 75014 Paris',
  '11 Rue Émile-Dubois, 75014 Paris',
  '78 Avenue Jean Moulin, 75014 Paris',
  '63 Rue de la Tombe-Issoire, 75014 Paris',
];

const TYPES_ACHETEUR = ['résidence principale', 'investissement', 'résidence secondaire'];

const DEALBREAKERS_POOL = [
  'rez-de-chaussée', 'DPE F ou G', 'vis-à-vis direct', 'sans ascenseur au-dessus du 3e',
  'vue cour sombre', 'travaux lourds', 'absence de cave', 'rue bruyante',
  'exposition nord', 'petit séjour', 'pas de balcon', 'cuisine fermée',
];

const POINTS_FORTS_POOL = [
  'financement validé', 'achète au comptant', 'déjà locataire dans le quartier',
  'famille sur place', 'déménagement urgent', 'très réactif', 'connaît bien le marché',
  'premier achat avec apport solide', 'vend son actuel en exclu chez nous',
  'profil cadre stable', 'apport personnel 30%+', 'pas de bien à vendre',
];

const PRIORITES_POOL = [
  'lumière', 'calme', 'proximité métro', 'extérieur', 'dernier étage',
  'cave', 'parking', 'cuisine équipée', 'séjour double', 'chambre parents séparée',
];

const OBJECTIONS_POOL = [
  'budget tendu', 'délai serré', 'travaux à prévoir', 'frais de notaire',
  'charges copro élevées', 'taux d\'emprunt actuel', 'compromis vente actuel',
];

const SITUATIONS_LOGEMENT = [
  'locataire actuel', 'propriétaire revend', 'hébergé famille',
  'expatrié de retour', 'primo-accédant',
];

function pickN(arr, min, max) {
  const n = faker.number.int({ min, max });
  return faker.helpers.shuffle([...arr]).slice(0, n);
}

function verbatimPrix(budgetMax) {
  if (budgetMax < 500000) return `On vise un truc autour de ${Math.round(budgetMax/1000)}k max, en vrai si on trouve sous on signe direct.`;
  if (budgetMax < 900000) return `Notre budget c'est ${Math.round((budgetMax-100000)/1000)}-${Math.round(budgetMax/1000)}k, on peut pousser un peu si vraiment c'est le coup de cœur.`;
  if (budgetMax < 1300000) return `On reste sous ${Math.round(budgetMax/1000)}k, idéalement ${Math.round((budgetMax-200000)/1000)}-${Math.round((budgetMax-100000)/1000)}k. Pas de compromis sur l'emplacement.`;
  return `Budget jusqu'à ${(budgetMax/1000000).toFixed(1)}M mais on cherche le bon dossier, on n'est pas pressés.`;
}

function actionSuggereePool(score) {
  if (score >= 8) return faker.helpers.arrayElement([
    'Présenter immédiatement le bien rue Daguerre — match parfait budget + secteur',
    'Programmer contre-visite ce week-end avant qu\'il signe ailleurs',
    'Confirmer rendez-vous notaire mardi',
    'Verrouiller l\'offre — il a déjà fait une offre concurrente lundi',
  ]);
  if (score >= 5) return faker.helpers.arrayElement([
    'Relancer dans 3 jours pour proposer 2 nouveaux biens 14e',
    'Travailler le frein DPE en montrant le diagnostic technique',
    'Inviter à une nouvelle visite groupée vendredi',
    'Proposer le bien Mouton-Duvernet, surface compatible',
  ]);
  return faker.helpers.arrayElement([
    'Relancer dans 10 jours, projet pas mûr',
    'Garder en veille newsletter mensuelle',
    'Recontacter après les vacances scolaires',
    'Qualifier davantage le besoin lors du prochain échange',
  ]);
}

function transcriptVisite(acqNom, bienAdresse) {
  return `Bon écoute, je sors de la visite avec ${acqNom} sur le bien ${bienAdresse.split(',')[0]}. Franchement bonne ambiance, ils ont vraiment accroché sur les volumes du séjour. Ils m'ont posé pas mal de questions sur les charges et la copropriété, signe qu'ils projettent. Le mari m'a dit qu'ils en parlaient ce week-end. Je les sens chauds mais pas encore prêts à signer ce soir.`;
}

function crVendeur(bienAdresse) {
  return `Visite réalisée ce jour sur votre bien ${bienAdresse.split(',')[0]}. Acquéreurs très intéressés, profil sérieux avec financement en place. Retours positifs sur les volumes et l'emplacement. Quelques questions sur les charges courantes auxquelles j'ai pu répondre précisément. Je reviens vers vous sous 48h avec leur retour formel.`;
}

function crInternal(score, freins, points) {
  return `• Score : ${score}/10\n• Freins identifiés : ${freins.join(', ') || 'aucun majeur'}\n• Signaux achat : ${points.slice(0, 2).join(', ')}\n• Action immédiate : relance ciblée sous 72h`;
}

// ============================================================================
// HELPERS DB
// ============================================================================

async function batchUpsert(table, rows, opts = {}) {
  if (!rows.length) return { count: 0 };
  const BATCH = 20;
  let total = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const slice = rows.slice(i, i + BATCH);
    const q = supabase.from(table).upsert(slice, opts);
    const { error, data } = await q.select();
    if (error) {
      console.error(`  ✗ ${table} batch ${i}-${i + slice.length}: ${error.message}`);
    } else {
      total += data?.length || slice.length;
    }
  }
  return { count: total };
}

async function batchInsert(table, rows) {
  if (!rows.length) return { count: 0 };
  const BATCH = 20;
  let total = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const slice = rows.slice(i, i + BATCH);
    const { error, data } = await supabase.from(table).insert(slice).select();
    if (error) {
      console.error(`  ✗ ${table} batch ${i}-${i + slice.length}: ${error.message}`);
    } else {
      total += data?.length || slice.length;
    }
  }
  return { count: total };
}

// ============================================================================
// MAIN
// ============================================================================

async function main() {
  console.log('🌱 Seed démo Vasseur Immobilier Paris 14e\n');
  const passwordHash = await bcrypt.hash('demo123', 10);

  // ========== 1. AGENCIES ==========
  console.log('▸ 1. agencies');
  let agencyId;
  {
    const { data: existing } = await supabase.from('agencies').select('id').eq('name', AGENCY_NAME).limit(1);
    if (existing && existing.length > 0) {
      agencyId = existing[0].id;
      console.log(`  ↻ existante (id=${agencyId.slice(0, 8)})`);
    } else {
      agencyId = uuid();
      const { error } = await supabase.from('agencies').insert({ id: agencyId, name: AGENCY_NAME });
      if (error) { console.error(`  ✗ ${error.message}`); process.exit(1); }
      console.log(`  ✓ créée (id=${agencyId.slice(0, 8)})`);
    }
  }

  // ========== 2. AGENTS ==========
  console.log('▸ 2. agents');
  const AGENTS = [
    { email: 'david@vasseur-immo.fr', nom: 'David Vasseur', telephone: '0623456789' },
    { email: 'sophie@vasseur-immo.fr', nom: 'Sophie Martin', telephone: '0734567890' },
  ];
  const agentRows = [];
  for (const a of AGENTS) {
    const { data: existing } = await supabase.from('agents').select('id').eq('email', a.email).limit(1);
    if (existing && existing.length > 0) {
      agentRows.push({ ...a, id: existing[0].id });
      console.log(`  ↻ ${a.email} (préservé)`);
    } else {
      const id = uuid();
      const row = { id, email: a.email, password_hash: passwordHash, nom: a.nom, telephone: a.telephone, agence_nom: AGENCY_NAME };
      const { error } = await supabase.from('agents').insert(row);
      if (error) { console.error(`  ✗ ${a.email}: ${error.message}`); }
      else { agentRows.push(row); console.log(`  ✓ ${a.email}`); }
    }
  }
  if (agentRows.length === 0) { console.error('Aucun agent disponible, abort.'); process.exit(1); }
  const agentIds = agentRows.map(a => a.id);

  // ========== 3. BIENS ==========
  console.log('▸ 3. biens');
  const bienRows = ADRESSES_14E.map((adresse, i) => {
    const surface = faker.number.int({ min: 28, max: 160 });
    const nbPieces = surface < 35 ? 1 : surface < 55 ? 2 : surface < 80 ? 3 : surface < 110 ? 4 : 5;
    const prixM2 = faker.number.int({ min: 8500, max: 11500 });
    const prix = Math.round((surface * prixM2) / 1000) * 1000;
    return {
      id: uuid(),
      adresse,
      agency_id: agencyId,
      agent_id: agentIds[i % agentIds.length],
      prix,
      surface,
      nb_pieces: nbPieces,
      description: `Bel appartement ${nbPieces} pièces de ${surface}m² dans le 14e arrondissement. ${faker.helpers.arrayElement(['Lumineux', 'Calme', 'Traversant', 'Refait à neuf', 'Avec balcon'])}, proche commerces et métro.`,
    };
  });
  const biensRes = await batchUpsert('biens', bienRows, { onConflict: 'adresse' });
  console.log(`  ✓ ${biensRes.count}/${bienRows.length} biens`);

  // Récupérer les IDs réels (au cas où upsert a override)
  const { data: biensReels } = await supabase.from('biens').select('id, adresse').in('adresse', ADRESSES_14E);
  const biensFinal = biensReels || bienRows;

  // ========== 4. ACQUEREURS ==========
  console.log('▸ 4. acquereurs');
  const acqRows = [];
  for (let i = 1; i <= 100; i++) {
    const num = String(i).padStart(3, '0');
    const isChaud = i <= 20;
    const isTiede = i > 20 && i <= 60;
    const score = isChaud ? faker.number.int({ min: 8, max: 9 })
                : isTiede ? faker.number.int({ min: 5, max: 7 })
                : faker.number.int({ min: 2, max: 4 });
    const confidence = isChaud ? 'elevee' : isTiede ? 'moyenne' : 'fragile';
    const statut = isChaud ? 'chaud' : isTiede ? 'tiede' : 'froid';
    const prixIdeal = faker.number.int({ min: 350, max: 1300 }) * 1000;
    const prixMax = prixIdeal + faker.number.int({ min: 50, max: 200 }) * 1000;
    const nomComplet = `${faker.person.firstName()} ${faker.person.lastName()}`;
    const relanceDays = isChaud ? faker.number.int({ min: 1, max: 3 })
                      : isTiede ? faker.number.int({ min: 4, max: 7 })
                      : faker.number.int({ min: 8, max: 14 });
    acqRows.push({
      id: uuid(),
      agency_id: agencyId,
      agent_id: faker.helpers.arrayElement(agentIds),
      nom: nomComplet,
      email: `acq-${num}@vasseur-demo.fr`,
      telephone: faker.helpers.arrayElement(['06', '07']) + faker.string.numeric(8),
      type_acheteur: faker.helpers.arrayElement(TYPES_ACHETEUR),
      situation_logement: faker.helpers.arrayElement(SITUATIONS_LOGEMENT),
      verbatim_prix: verbatimPrix(prixMax),
      prix_ideal: prixIdeal,
      prix_max: prixMax,
      intention_score: score,
      confidence_level: confidence,
      statut_suivi: statut,
      dealbreakers: pickN(DEALBREAKERS_POOL, 1, 3),
      objections: pickN(OBJECTIONS_POOL, 1, 2),
      points_forts: pickN(POINTS_FORTS_POOL, 2, 3),
      priorites: pickN(PRIORITES_POOL, 2, 4),
      action_suggeree: actionSuggereePool(score),
      date_prochaine_relance: new Date(Date.now() + relanceDays * 86400000).toISOString(),
      nombre_visites: isChaud ? faker.number.int({ min: 3, max: 5 }) : isTiede ? faker.number.int({ min: 1, max: 4 }) : faker.number.int({ min: 0, max: 1 }),
    });
  }
  const acqRes = await batchUpsert('acquereurs', acqRows, { onConflict: 'email' });
  console.log(`  ✓ ${acqRes.count}/100 acquéreurs (20 chauds, 40 tièdes, 40 froids)`);

  // Récupérer IDs réels
  const { data: acqReels } = await supabase.from('acquereurs').select('id, email, nom, intention_score').in('email', acqRows.map(a => a.email));
  const acqByEmail = Object.fromEntries((acqReels || []).map(a => [a.email, a]));
  const acqsActifs = acqRows.filter(a => a.intention_score >= 5).map(a => acqByEmail[a.email]).filter(Boolean);

  // ========== 5. JOBS ==========
  console.log('▸ 5. jobs (CHAUDS + TIÈDES uniquement)');
  const jobRows = [];
  const acqJobs = {}; // acq.id → [job.id...]
  for (const acq of acqsActifs) {
    const nbJobs = faker.number.int({ min: 1, max: 3 });
    acqJobs[acq.id] = [];
    for (let j = 0; j < nbJobs; j++) {
      const bien = faker.helpers.arrayElement(biensFinal);
      const jobId = uuid();
      acqJobs[acq.id].push({ id: jobId, bien_id: bien.id, bien_adresse: bien.adresse });
      const score = acq.intention_score;
      jobRows.push({
        id: jobId,
        agency_id: agencyId,
        agent_id: faker.helpers.arrayElement(agentIds),
        bien_id: bien.id,
        acquereur_id: acq.id,
        status: 'DONE',
        transcript_clean: transcriptVisite(acq.nom, bien.adresse),
        output_vendor: crVendeur(bien.adresse),
        output_internal: crInternal(score, pickN(DEALBREAKERS_POOL, 1, 2), pickN(POINTS_FORTS_POOL, 2, 3)),
        structured_output: { score, signaux: pickN(POINTS_FORTS_POOL, 2, 3), freins: pickN(DEALBREAKERS_POOL, 1, 2) },
      });
    }
  }
  const jobsRes = await batchInsert('jobs', jobRows);
  console.log(`  ✓ ${jobsRes.count} jobs DONE`);

  // ========== 6. DOSSIERS_AB (avec s) ==========
  console.log('▸ 6. dossiers_ab');
  const dossierRows = [];
  const dossierIds = []; // pour le miroir + timeline events
  const seenCouples = new Set(); // dédupe (acq, bien) — UNIQUE constraint
  for (const acq of acqsActifs) {
    const jobsForAcq = acqJobs[acq.id] || [];
    for (const j of jobsForAcq) {
      const key = `${acq.id}|${j.bien_id}`;
      if (seenCouples.has(key)) continue;
      seenCouples.add(key);
      const dossierId = uuid();
      const visitDaysAgo = faker.number.int({ min: 1, max: 30 });
      const nbVisites = faker.number.int({ min: 1, max: 3 });
      dossierRows.push({
        id: dossierId,
        acquereur_id: acq.id,
        bien_id: j.bien_id,
        dernier_job_id: j.id,
        agent_id: faker.helpers.arrayElement(agentIds),
        date_derniere_visite: new Date(Date.now() - visitDaysAgo * 86400000).toISOString().slice(0, 19),
        nb_visites: nbVisites,
        statut: acq.intention_score >= 8 ? 'offre_en_cours' : 'actif',
        intention_score: acq.intention_score,
        nego_offres: acq.intention_score >= 8 ? [{ montant: Math.round(acq.prix_ideal || 500000), date: new Date().toISOString() }] : [],
      });
      dossierIds.push({ id: dossierId, acquereurId: acq.id, bienId: j.bien_id, agentId: faker.helpers.arrayElement(agentIds), score: acq.intention_score, jobId: j.id, bienAdresse: j.bien_adresse, acqNom: acq.nom });
    }
  }
  const dosRes = await batchUpsert('dossiers_ab', dossierRows, { onConflict: 'acquereur_id,bien_id' });
  console.log(`  ✓ ${dosRes.count} dossiers_ab`);

  // ========== 7. DOSSIER_AB (sans s) — MIROIR MÊME UUID ==========
  console.log('▸ 7. dossier_ab (miroir même UUID)');
  const dossierABRows = dossierIds.map(d => ({
    id: d.id,
    acquereur_id: d.acquereurId,
    bien_id: d.bienId,
    agent_id: d.agentId,
    dernier_job_id: d.jobId,
    intention_score: d.score,
    statut: d.score >= 8 ? 'Chaud' : d.score >= 5 ? 'Tiede' : 'Froid',
  }));
  const dabRes = await batchUpsert('dossier_ab', dossierABRows, { onConflict: 'acquereur_id,bien_id' });
  console.log(`  ✓ ${dabRes.count} dossier_ab`);

  // ========== 8. TIMELINE_EVENTS ==========
  console.log('▸ 8. timeline_events');
  const timelineRows = [];
  for (const d of dossierIds) {
    const nb = faker.number.int({ min: 2, max: 4 });
    const types = d.score >= 8 ? ['visite', 'visite', 'relance', 'offre'] : ['visite', 'relance', 'visite', 'relance'];
    for (let k = 0; k < nb; k++) {
      const daysAgo = (nb - k) * faker.number.int({ min: 3, max: 10 });
      const type = types[k];
      timelineRows.push({
        id: uuid(),
        dossier_ab_id: d.id, // FK → dossiers_ab (avec s) per migration 009
        acquereur_id: d.acquereurId,
        bien_id: d.bienId,
        agent_id: d.agentId,
        type,
        type_event: type,
        date_event: new Date(Date.now() - daysAgo * 86400000).toISOString(),
        source: 'agent',
        contenu: type === 'visite' ? `Visite réalisée par ${d.acqNom} sur ${d.bienAdresse.split(',')[0]}` :
                 type === 'relance' ? `Relance téléphonique — message vocal laissé` :
                 `Offre déposée à ${Math.round((400 + Math.random()*600) * 1000)}€`,
        note: type === 'offre' ? 'Offre formalisée par mail le jour même' : null,
      });
    }
  }
  const tlRes = await batchInsert('timeline_events', timelineRows);
  console.log(`  ✓ ${tlRes.count} timeline_events`);

  // ========== 9. ACTIONS_SUIVI ==========
  console.log('▸ 9. actions_suivi');
  const actionRows = acqsActifs.map(acq => {
    const jobs = acqJobs[acq.id] || [];
    const j = jobs[0];
    const days = acq.intention_score >= 8 ? faker.number.int({ min: 1, max: 3 }) : faker.number.int({ min: 4, max: 10 });
    const typeAction = acq.intention_score >= 8 ? 'relance_offre' : 'relance_simple';
    return {
      id: uuid(),
      acquereur_id: acq.id,
      bien_id: j?.bien_id || null,
      agent_id: faker.helpers.arrayElement(agentIds),
      job_id: j?.id || null,
      type: typeAction,
      type_action: typeAction,
      statut: 'a_faire',
      priorite: acq.intention_score >= 8 ? 'haute' : 'normale',
      delai: `${days}j`,
      argumentaire: actionSuggereePool(acq.intention_score),
      date_prevue: new Date(Date.now() + days * 86400000).toISOString(),
    };
  });
  const actRes = await batchInsert('actions_suivi', actionRows);
  console.log(`  ✓ ${actRes.count} actions_suivi`);

  // ========== RÉCAP ==========
  console.log('\n✅ SEED TERMINÉ');
  console.log(`   1 agence    : ${AGENCY_NAME}`);
  console.log(`   ${agentRows.length} agents     : ${agentRows.map(a => a.email).join(', ')}`);
  console.log(`   ${biensRes.count} biens      Paris 14e`);
  console.log(`   ${acqRes.count} acquéreurs (20 chauds, 40 tièdes, 40 froids)`);
  console.log(`   ${jobsRes.count} jobs       DONE`);
  console.log(`   ${dosRes.count} dossiers_ab + ${dabRes.count} dossier_ab (miroir)`);
  console.log(`   ${tlRes.count} timeline_events`);
  console.log(`   ${actRes.count} actions_suivi a_faire`);
  console.log('\n   Login démo : david@vasseur-immo.fr / demo123');
}

main().catch(err => { console.error('\n💥 SEED FAILED:', err); process.exit(1); });
