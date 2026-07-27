/**
 * scripts/test-matching-flou.js — Matching flexible + désambiguïsation par boutons (2026-07-27).
 *
 * PARTIE 1 (offline) : unités du comparateur match-text.compareNames + matching.classerCandidats
 *   — « Food & Shop » ≡ « Food and Shop » (exact), mots dans le désordre + mots vides (exact),
 *   « Artur » ≈ « Arthur » (approximatif Levenshtein), « dabns » → rien sans crash,
 *   non-régression des matchs exacts historiques.
 * PARTIE 2 (offline, mocks) : désambiguïsation — 2 candidats → 2 boutons, 5 → liste numérotée,
 *   clic bouton → reprise de l'action d'origine (CR / rédaction / fiche / conseil / CRM),
 *   jeton anti-bouton-périmé, réponse numéro en texte, « non » annule, checks structurels.
 * PARTIE 3 (--live) : mesure du taux de match sur la VRAIE table prospects — 20 recherches
 *   représentatives (nom exact, mots inversés, faute de frappe, nom partiel) comparées
 *   AVANT (ancienne logique sous-chaîne compacte) / APRÈS (classerCandidats).
 *
 * Lancer : node scripts/test-matching-flou.js [--live]   (exit 0 = OK, 1 = échec)
 */

'use strict';

const LIVE = process.argv.includes('--live');
if (LIVE) require('dotenv').config();

// Timeout dur global (les modules ouvrent des setInterval → exit explicite obligatoire).
setTimeout(() => { console.error('⏱️ TIMEOUT GLOBAL (3 min) — un test est bloqué'); process.exit(1); }, 3 * 60 * 1000);

// ------------------------------------------------------------------ mocks (AVANT tout require)
function injectCache(relPath, exportsObj) {
  const p = require.resolve(relPath);
  require.cache[p] = { id: p, filename: p, loaded: true, exports: exportsObj };
}

// Supabase : réel en --live (mesure lecture seule), mock inerte sinon.
let realSupabase = null;
if (LIVE) {
  realSupabase = require('../src/shared/supabase').supabase;
} else {
  injectCache('../src/shared/supabase', { supabase: { from: () => { throw new Error('supabase mock: pas de réseau dans ce test'); } } });
}

// Client WhatsApp : capture des envois (aucun message ne part jamais).
const sent = { texts: [], buttons: [] };
injectCache('../src/modules/whatsapp/client', {
  sendTextMessage: async (to, text) => { sent.texts.push({ to, text: String(text) }); return { ok: true }; },
  sendQuickReplyButtons: async (to, body, buttons) => { sent.buttons.push({ to, body: String(body), buttons }); return { ok: true }; },
  downloadMedia: async () => Buffer.from(''),
  sendTypingIndicator: async () => {},
  sendTemplate: async () => ({}),
});

// Sessions : en mémoire (pas de Supabase).
const sessions = new Map();
const sessionStoreMock = {
  getSession: async (phone) => ({ state: 'idle', ...(sessions.get(phone) || {}) }),
  saveSession: async (phone, obj) => { sessions.set(phone, { ...obj }); },
  clearSession: async (phone) => { sessions.delete(phone); },
};
injectCache('../src/modules/whatsapp/session-store', sessionStoreMock);
injectCache('../src/modules/whatsapp/flows', { getSession: sessionStoreMock.getSession });

// Closer de test reconnu.
const FROM = '33600000042';
injectCache('../src/modules/snapss/closers', {
  resolveCloser: async () => ({ closer: { numero: FROM, apiKey: 'KEY_TEST', nom: 'Testeur' } }),
  UNKNOWN_MSG: 'inconnu',
});

// Cibles de reprise : SPIES purs (la désambiguïsation ne teste que le ROUTAGE de la reprise).
const spies = { leadConf: [], redacReply: [], fiche: [], resume: [], crm: [] };
injectCache('../src/modules/whatsapp/calls-handler', {
  handleLeadConfirmation: async (from, text) => { spies.leadConf.push({ from, text }); return true; },
});
injectCache('../src/modules/snapss/redaction-command', {
  handleRedactionReply: async (from, text) => { spies.redacReply.push({ from, text }); return true; },
});
injectCache('../src/modules/snapss/agent-tools', {
  loadFicheComplete: async (id) => (id === 'p-ko' ? null : { id, entreprise: `Fiche-${id}`, notes_crm: [], derniers_appels_analyses: [], frustrations: [] }),
  formatFiche: (f) => `FICHE:${f.id}`,
  proposerEcritureCrm: async (from, args) => { spies.crm.push({ from, args }); return { toLLM: null, terminal: true }; },
});
injectCache('../src/modules/snapss/agent', {
  resumeAgentWithFiche: async (from, userText, fiche) => { spies.resume.push({ from, userText, fiche }); return true; },
});

// ------------------------------------------------------------------ modules sous test
const { compareNames, tokensOf, squashFold } = require('../src/modules/snapss/match-text');
const disambiguation = require('../src/modules/snapss/disambiguation');

// classerCandidats est pur : on le charge SANS tirer matching.js entier en mode offline
// (matching require sync.js → client réseau). En --live on prend le vrai module.
let classerCandidats;
if (LIVE) {
  ({ classerCandidats } = require('../src/modules/snapss/matching'));
} else {
  injectCache('../src/modules/snapss/sync', { syncLeads: async () => {}, getLiveSnapshot: () => null });
  ({ classerCandidats } = require('../src/modules/snapss/matching'));
}

// ------------------------------------------------------------------ harnais
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra !== undefined ? ` — ${extra}` : ''}`); }
}
const lastButtons = () => sent.buttons[sent.buttons.length - 1];
const lastText = () => (sent.texts.length ? sent.texts[sent.texts.length - 1].text : '');
function resetCapture() { sent.texts.length = 0; sent.buttons.length = 0; for (const k of Object.keys(spies)) spies[k].length = 0; }

// ------------------------------------------------------------------ PARTIE 1 : comparateur
function partie1() {
  console.log('\n[1] compareNames — normalisation agressive + tolérance de faute');
  check('« Food & Shop » ≡ « Food and Shop » → exact', compareNames('Food & Shop', 'Food and Shop') === 'exact', compareNames('Food & Shop', 'Food and Shop'));
  check('« food shop » ≡ « Food and Shop » → exact (désordre + mots vides)', compareNames('food shop', 'Food and Shop') === 'exact');
  check('« shop food » ≡ « Food & Shop » → exact (ordre inversé)', compareNames('shop food', 'Food & Shop') === 'exact');
  check('« Artur » ≈ « Arthur » → fuzzy (Levenshtein 1)', compareNames('Artur', 'Arthur') === 'fuzzy', compareNames('Artur', 'Arthur'));
  check('« dabns » vs « Food and Shop » → null (pas de crash)', compareNames('dabns', 'Food and Shop') === null);
  check('« Café du Centre » ≡ « cafe centre » → exact (accents + mots vides)', compareNames('cafe centre', 'Café du Centre') === 'exact');
  check('« L\'Atelier » ≡ « atelier » → exact (apostrophe + l\')', compareNames("L'Atelier", 'Atelier') === 'exact');
  check('« Jean-Pierre » ≡ « jean pierre » → exact (tiret)', compareNames('Jean-Pierre', 'jean pierre') === 'exact');
  check('« UNICARouen » ≡ « Unica Rouen » → exact (noms collés, historique)', compareNames('UNICARouen', 'Unica Rouen') === 'exact');
  check('« Barber » ⊂ « QC Barber » → subset (nom partiel)', compareNames('Barber', 'QC Barber') === 'subset');
  check('« restau » ≈ « resto » → fuzzy (1 faute, mots ≤ 5)', ['fuzzy', 'subset'].includes(compareNames('restau', 'resto')), compareNames('restau', 'resto'));
  check('« Barbercheap » vs « Barberchip » → fuzzy (2 fautes, mot long)', compareNames('Barbercheap', 'Barberchip') === 'fuzzy', compareNames('Barbercheap', 'Barberchip'));
  check('mots 1-2 lettres : jamais de tolérance (« qc » ≠ « qd »)', compareNames('qc', 'qd') === null);
  check('dictée bavarde : « restaurant chez marco » ⊃ « Marco » → superset', compareNames('restaurant chez marco', 'Marco') === 'superset');
  check('« 3D Suana Club » vs « Club » → superset (pas subset)', compareNames('3D Suana Club', 'Club') === 'superset');
  check('vide vs vide → null', compareNames('', '') === null);
  check('tokensOf retire les mots vides', JSON.stringify(tokensOf('le café de la gare')) === JSON.stringify(['cafe', 'gare']), JSON.stringify(tokensOf('le café de la gare')));
  check('squashFold : « Food & Shop » → foodshop', squashFold('Food & Shop') === 'foodshop', squashFold('Food & Shop'));

  console.log('\n[1b] classerCandidats — priorités + approx');
  const rows = [
    { id: 'A', nom_entreprise: 'Food and Shop', nom_contact: 'Arthur' },
    { id: 'B', nom_entreprise: 'Food & Shop 91', nom_contact: 'Karim' },
    { id: 'C', nom_entreprise: 'QC Barber', nom_contact: 'Cameron' },
    { id: 'D', nom_entreprise: null, nom_contact: 'Zimouche' },
  ];
  const r1 = classerCandidats(rows, 'Food & Shop');
  check('« Food & Shop » → exact unique = A (pas B, subset)', r1.matches.length === 1 && r1.matches[0].id === 'A' && !r1.approx, JSON.stringify(r1.matches.map((m) => m.id)));
  const r2 = classerCandidats(rows, 'food shop');
  check('« food shop » → exact unique = A', r2.matches.length === 1 && r2.matches[0].id === 'A' && !r2.approx);
  const r3 = classerCandidats(rows, 'Artur');
  check('« Artur » → approx sur contact Arthur (A)', r3.approx === true && r3.matches.length === 1 && r3.matches[0].id === 'A', JSON.stringify(r3));
  const r4 = classerCandidats(rows, 'dabns');
  check('« dabns » → aucun candidat, pas de crash', r4.matches.length === 0);
  const r5 = classerCandidats(rows, 'Zimouche');
  check('contact seul (« Zimouche ») → D (non-régression lead sans entreprise)', r5.matches.length === 1 && r5.matches[0].id === 'D' && !r5.approx);
  const r6 = classerCandidats(rows, 'QC Barber');
  check('nom complet exact (« QC Barber ») → unique, sans désambiguïsation', r6.matches.length === 1 && r6.matches[0].id === 'C' && !r6.approx);
  const r7 = classerCandidats(rows, 'food');
  check('« food » (générique) → 2 candidats (A et B, subset)', r7.matches.length === 2 && !r7.approx, JSON.stringify(r7.matches.map((m) => m.id)));
  // Cas réel de la mesure live : un nom COURT inclus dans la saisie ne doit pas voler la
  // priorité au vrai lead matché en flou complet (typo).
  const rows2 = [
    { id: 'S', nom_entreprise: '3D Sauna Club', nom_contact: null },
    { id: 'K', nom_entreprise: 'Club', nom_contact: null },
  ];
  const r8 = classerCandidats(rows2, '3D Suana Club');
  check('« 3D Suana Club » → le flou complet (S) prime sur le superset (K)', r8.matches.length === 1 && r8.matches[0].id === 'S' && r8.approx === true, JSON.stringify(r8));
  const r9 = classerCandidats(rows2, 'on vient de voir le club');
  check('superset reste matchable quand rien de mieux (« …le club » → K)', r9.matches.length === 1 && r9.matches[0].id === 'K' && !r9.approx, JSON.stringify(r9));
}

// ------------------------------------------------------------------ PARTIE 2 : désambiguïsation
async function partie2() {
  const C2 = [
    { id: 'p1', snapss_id: 's1', nom_entreprise: 'Food and Shop', nom_contact: 'Arthur' },
    { id: 'p2', snapss_id: 's2', nom_entreprise: 'Food & Shop 91', nom_contact: 'Karim' },
  ];
  const C5 = Array.from({ length: 5 }, (_, i) => ({ id: `q${i + 1}`, snapss_id: `t${i + 1}`, nom_entreprise: `Resto ${i + 1}`, nom_contact: null }));

  console.log('\n[2a] 2 candidats → message à 2 boutons');
  resetCapture(); sessions.clear();
  await disambiguation.armAgentDisambiguation(FROM, { action: 'chercher_lead', cible: 'food shop', user_text: 'il en est où food shop ?', candidates: C2 });
  const b2 = lastButtons();
  check('message à boutons envoyé', !!b2, JSON.stringify(sent));
  check('2 boutons (1 par candidat)', b2 && b2.buttons.length === 2);
  check('titres = nom_entreprise (nom_contact), ≤ 20 car', b2 && b2.buttons.every((x) => x.title.length <= 20) && /Food and Shop/.test(b2.buttons[0].title));
  check('ids agdis_<n>_<jeton>', b2 && b2.buttons.every((x, i) => new RegExp(`^agdis_${i + 1}_[a-z0-9]+$`).test(x.id)), b2 && JSON.stringify(b2.buttons.map((x) => x.id)));
  const s2a = await sessionStoreMock.getSession(FROM);
  check('état agent_disambiguate armé', s2a.state === 'agent_disambiguate' && s2a.agent_disambiguate.candidates.length === 2);

  console.log('\n[2b] clic bouton → reprise chercher_lead (agent relancé avec la fiche du choix)');
  const jeton = b2.buttons[1].id.split('_')[2];
  resetCapture();
  await disambiguation.handleDisambiguationButton(FROM, `agdis_2_${jeton}`);
  check('resumeAgentWithFiche appelé', spies.resume.length === 1, JSON.stringify(spies.resume));
  check('avec la demande d\'origine', spies.resume[0] && spies.resume[0].userText === 'il en est où food shop ?');
  check('avec la fiche du lead CHOISI (p2)', spies.resume[0] && spies.resume[0].fiche && spies.resume[0].fiche.id === 'p2');
  check('état retombé à idle', (await sessionStoreMock.getSession(FROM)).state === 'idle');

  console.log('\n[2c] 5 candidats → liste numérotée, réponse texte « 3 » → reprise fiche_lead');
  resetCapture(); sessions.clear();
  await disambiguation.armAgentDisambiguation(FROM, { action: 'fiche_lead', cible: 'resto', user_text: 'fiche resto', candidates: C5 });
  check('AUCUN bouton (4+ candidats)', sent.buttons.length === 0);
  check('liste numérotée 1-5 envoyée', /1\. Resto 1[\s\S]*5\. Resto 5/.test(lastText()), lastText());
  check('consigne numéro/non', /num[ée]ro \(1-5\)/.test(lastText()));
  resetCapture();
  const ok3 = await require('../src/modules/snapss/disambiguation').handleDisambiguationReply(FROM, '3');
  check('« 3 » consommé', ok3 === true);
  check('fiche du candidat 3 envoyée directement', sent.texts.some((t) => t.text === 'FICHE:q3'), JSON.stringify(sent.texts));

  console.log('\n[2d] mettre_a_jour_crm ambigu → choix → proposition CRM re-armée sur le lead choisi');
  resetCapture(); sessions.clear();
  await disambiguation.armAgentDisambiguation(FROM, { action: 'mettre_a_jour_crm', cible: 'food', args: { statut: 'PERDU', note: null, rdv_datetime: null }, candidates: C2 });
  const bd = lastButtons();
  const jetonD = bd.buttons[0].id.split('_')[2];
  resetCapture();
  await disambiguation.handleDisambiguationButton(FROM, `agdis_1_${jetonD}`);
  check('proposerEcritureCrm rappelé avec lead_id du choix', spies.crm.length === 1 && spies.crm[0].args.lead_id === 'p1' && spies.crm[0].args.statut === 'PERDU', JSON.stringify(spies.crm));

  console.log('\n[2e] routage vers les flux porteurs existants (CR vocal + rédaction)');
  resetCapture(); sessions.clear();
  const now = Date.now();
  sessions.set(FROM, { state: 'attente_confirmation_lead', pending_call: { call_id: 'c1', candidates: C2, created_at: now } });
  await disambiguation.handleDisambiguationButton(FROM, `agdis_2_${now.toString(36)}`);
  check('CR vocal : clic → handleLeadConfirmation("2")', spies.leadConf.length === 1 && spies.leadConf[0].text === '2', JSON.stringify(spies.leadConf));
  resetCapture(); sessions.clear();
  sessions.set(FROM, { state: 'attente_redaction', pending_redaction: { candidates: C2, created_at: now } });
  await disambiguation.handleDisambiguationButton(FROM, `agdis_1_${now.toString(36)}`);
  check('rédaction : clic → handleRedactionReply("1")', spies.redacReply.length === 1 && spies.redacReply[0].text === '1', JSON.stringify(spies.redacReply));

  console.log('\n[2f] garde-fous : jeton périmé, « non », texte libre');
  resetCapture(); sessions.clear();
  sessions.set(FROM, { state: 'attente_confirmation_lead', pending_call: { call_id: 'c1', candidates: C2, created_at: now } });
  await disambiguation.handleDisambiguationButton(FROM, 'agdis_1_zzzz');
  check('jeton périmé → rien repris + message « périmé »', spies.leadConf.length === 0 && /périmée/.test(lastText()), lastText());
  resetCapture(); sessions.clear();
  await disambiguation.armAgentDisambiguation(FROM, { action: 'chercher_lead', cible: 'x', user_text: 'x', candidates: C2 });
  resetCapture();
  check('« non » → annulation propre', (await disambiguation.handleDisambiguationReply(FROM, 'non')) === true && /annule/.test(lastText()));
  check('état idle après « non »', (await sessionStoreMock.getSession(FROM)).state === 'idle');
  sessions.clear();
  await disambiguation.armAgentDisambiguation(FROM, { action: 'chercher_lead', cible: 'x', user_text: 'x', candidates: C2 });
  const okLibre = await disambiguation.handleDisambiguationReply(FROM, 'lance-moi un sprint de 10');
  check('texte libre → question abandonnée, message rendu au routing (false)', okLibre === false && (await sessionStoreMock.getSession(FROM)).state === 'idle');

  console.log('\n[2g] checks structurels des points de branchement');
  const fs = require('fs');
  const src = (p) => fs.readFileSync(require.resolve(p), 'utf8');
  const at = src('../src/modules/snapss/agent-tools.js');
  check('agent-tools : chercher_lead + fiche_lead + CRM branchés sur armAgentDisambiguation', (at.match(/armAgentDisambiguation/g) || []).length >= 4, (at.match(/armAgentDisambiguation/g) || []).length);
  check('agent-tools : CR générique → sendConfirmationLead', /sendConfirmationLead/.test(at));
  check('calls-handler : 2 sites → sendConfirmationLead', (src('../src/modules/whatsapp/calls-handler.js').match(/sendConfirmationLead/g) || []).length >= 3);
  check('redaction-command : boutons 2-3 candidats', /sendCandidatesChoice/.test(src('../src/modules/snapss/redaction-command.js')));
  check('button-handlers : préfixe agdis_ routé', /agdis_/.test(src('../src/modules/whatsapp/button-handlers.js')));
  check('routes : état agent_disambiguate intercepté', /agent_disambiguate/.test(src('../src/modules/whatsapp/routes.js')));
}

// ------------------------------------------------------------------ PARTIE 3 : mesure --live
// Ancienne logique (avant fix) : reproduite à l'identique depuis l'ex-matchProspectOnce
// (squash equality → sous-chaîne compacte ≥ 4 → contact equality → contact sous-chaîne).
function oldNormalize(s) {
  return (s == null ? '' : String(s)).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
function oldSquash(s) { return oldNormalize(s).replace(/ /g, ''); }
function oldMatch(rows, rawTarget) {
  const targetSq = oldSquash(rawTarget);
  if (!targetSq || targetSq.length < 2) return [];
  let matches = rows.filter((p) => oldSquash(p.nom_entreprise) === targetSq);
  if (matches.length === 0 && targetSq.length >= 4) {
    matches = rows.filter((p) => { const ne = oldSquash(p.nom_entreprise); return ne.length >= 4 && (ne.includes(targetSq) || targetSq.includes(ne)); });
  }
  if (matches.length === 0) matches = rows.filter((p) => oldSquash(p.nom_contact) === targetSq);
  if (matches.length === 0 && targetSq.length >= 4) {
    matches = rows.filter((p) => { const nc = oldSquash(p.nom_contact); return nc.length >= 4 && (nc.includes(targetSq) || targetSq.includes(nc)); });
  }
  return matches;
}

async function fetchAllProspects() {
  const out = [];
  const CHUNK = 1000;
  for (let fromIdx = 0; ; fromIdx += CHUNK) {
    const { data, error } = await realSupabase
      .from('prospects')
      .select('id, snapss_id, nom_entreprise, nom_contact')
      .order('id', { ascending: true })
      .range(fromIdx, fromIdx + CHUNK - 1);
    if (error) throw new Error(`prospects: ${error.message}`);
    out.push(...(data || []));
    if (!data || data.length < CHUNK) break;
  }
  return out;
}

/** Variantes représentatives d'une recherche à partir d'un nom réel. */
function variantes(nom) {
  const mots = nom.trim().split(/\s+/);
  const inverse = mots.slice().reverse().join(' ');
  const long = mots.slice().sort((a, b) => b.length - a.length)[0];
  const i = Math.floor(long.length / 2);
  const typo = long.slice(0, i - 1) + long[i] + long[i - 1] + long.slice(i + 1); // 2 lettres échangées
  const typoDansNom = nom.replace(long, typo);
  return [
    { type: 'nom exact', q: nom },
    { type: 'mots inversés', q: inverse },
    { type: 'faute de frappe', q: typoDansNom },
    { type: 'nom partiel', q: long },
  ];
}

async function partie3() {
  console.log('\n[3] MESURE LIVE — 20 recherches représentatives, AVANT vs APRÈS');
  const rows = await fetchAllProspects();
  console.log(`  ${rows.length} prospects chargés (lecture seule, paginée)`);
  // Panel déterministe : 5 leads à nom multi-mots (≥ 2 mots ≥ 4 lettres), ordre alphabétique.
  const panel = rows
    .filter((r) => r.nom_entreprise && r.nom_entreprise.trim().split(/\s+/).filter((w) => w.length >= 4).length >= 2)
    .sort((a, b) => String(a.nom_entreprise).localeCompare(String(b.nom_entreprise)))
    .filter((r, idx, arr) => idx === 0 || r.nom_entreprise !== arr[idx - 1].nom_entreprise)
    .slice(0, 5);
  let oldOk = 0, newOk = 0, total = 0;
  for (const lead of panel) {
    for (const v of variantes(lead.nom_entreprise)) {
      total++;
      const avant = oldMatch(rows, v.q).some((m) => m.id === lead.id);
      const res = classerCandidats(rows, v.q);
      const apres = res.matches.some((m) => m.id === lead.id);
      if (avant) oldOk++;
      if (apres) newOk++;
      console.log(`  ${apres ? '✅' : '❌'} [${v.type}] « ${v.q} » → attendu « ${lead.nom_entreprise} » · avant=${avant ? 'match' : 'RATÉ'} · après=${apres ? (res.approx ? 'match (approx)' : 'match') : 'RATÉ'} (${res.matches.length} candidat${res.matches.length > 1 ? 's' : ''})`);
    }
  }
  console.log(`\n  TAUX DE MATCH — avant : ${oldOk}/${total} (${Math.round((oldOk / total) * 100)} %) · après : ${newOk}/${total} (${Math.round((newOk / total) * 100)} %)`);
  check('le taux de match APRÈS ≥ AVANT', newOk >= oldOk, `${newOk} vs ${oldOk}`);
  check('les 20 recherches passent après le fix', newOk === total, `${newOk}/${total}`);

  // Cas réels signalés (si présents en base) : Food & Shop / Artur.
  const food = rows.find((r) => /food\s*(and|&)?\s*shop/i.test(r.nom_entreprise || ''));
  if (food) {
    const vAmp = classerCandidats(rows, food.nom_entreprise.replace(/\band\b/i, '&').replace(/\s*&\s*/, ' & '));
    console.log(`  Cas réel « ${food.nom_entreprise} » : variante & → ${vAmp.matches.some((m) => m.id === food.id) ? 'match' : 'RATÉ'}`);
    check('cas réel Food & Shop ↔ and', vAmp.matches.some((m) => m.id === food.id));
    if (food.nom_contact) {
      const typoContact = food.nom_contact.replace(/h/i, '');
      const vc = classerCandidats(rows, typoContact);
      console.log(`  Cas réel contact « ${typoContact} » (typo de ${food.nom_contact}) → ${vc.matches.some((m) => m.id === food.id) ? `match${vc.approx ? ' (approx)' : ''}` : 'RATÉ'}`);
    }
  }
}

// ------------------------------------------------------------------ main
(async () => {
  console.log('=== TEST MATCHING FLOU + DÉSAMBIGUÏSATION (2026-07-27) ===');
  partie1();
  await partie2();
  if (LIVE) await partie3();
  else console.log('\n[3] mesure live sautée (relancer avec --live pour le taux avant/après réel)');
  console.log(`\n${'='.repeat(52)}`);
  console.log(fail === 0 ? `✅ TOUT PASSE — ${pass} assertions` : `❌ ${fail} échec(s) sur ${pass + fail} assertions`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error('CRASH test:', e); process.exit(1); });
