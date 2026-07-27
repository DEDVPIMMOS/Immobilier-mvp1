/**
 * snapss/matching.js — Rattache un call au bon prospect (CONTEXT §1bis, §2).
 * Matching par entreprise puis contact, TOLÉRANT (match-text : casse/accents, & ≡ and ≡ et,
 * mots vides, ordre des mots libre, typos Levenshtein → drapeau `approx`), construction du
 * message de confirmation, et écriture de calls.prospect_id (= prospects.id INTERNE, jamais
 * snapss_id). AUCUNE écriture vers l'API Snapss ici — uniquement notre base.
 */

const { supabase } = require('../../shared/supabase');
const { syncLeads, getLiveSnapshot } = require('./sync');
const { compareNames, squashFold } = require('./match-text');

const MAX_CANDIDATES = 8; // au-delà, on tronque la liste affichée (nom trop générique)

// Filet anti « lead pas encore syncé » : sur un match vide, on resynchronise depuis l'API
// Snapss puis on retente UNE fois. Cooldown PAR CLOSER (bucket) pour ne pas marteler l'API.
const _lastAutoSyncByBucket = new Map(); // bucket → timestamp ms
const AUTO_SYNC_COOLDOWN_MS = 2 * 60 * 1000;

const FRUSTRATION_LABELS = {
  paper_card: 'carte papier',
  no_loyalty: 'pas de fidélité',
  no_return: 'clients ne reviennent pas',
  promos_no_impact: 'promos sans impact',
  no_communication: 'pas de com',
};

/** Normalise une chaîne : minuscules, sans accents, alphanumérique espacé. */
function normalize(s) {
  return (s == null ? '' : String(s))
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Extrait le nom d'entreprise depuis lead_evoque ("Cameron de QC Barber" → "QC Barber"). */
function companyFromLeadEvoque(leadEvoque) {
  if (!leadEvoque) return '';
  const m = String(leadEvoque).match(/\b(?:de|chez|du|des|d')\s+(.+)$/i);
  return (m ? m[1] : leadEvoque).trim();
}

/** Étiquette lisible d'un prospect : "QC Barber (Cameron)". Lead sans entreprise → nom du contact. */
function prospectLabel(p) {
  if (!p.nom_entreprise) return p.nom_contact || '(lead sans nom)';
  return p.nom_contact ? `${p.nom_entreprise} (${p.nom_contact})` : p.nom_entreprise;
}

/**
 * Classement PUR (sans réseau) des candidats pour une cible — comparaison tolérante via
 * match-text.compareNames (casse/accents/&≡and≡et/mots vides/ordre des mots/typos).
 * Priorité : entreprise exacte > entreprise partielle > contact exact > contact partiel >
 * flou complet (typo, approximatif) > nom inclus dans la saisie (dictée bavarde) >
 * recouvrement partiel (approximatif). Exporté pour tests et mesure.
 * @returns {{matches:Array, approx:boolean}} approx=true → rapprochement par faute de frappe,
 *          à PROPOSER au closer, jamais à utiliser en silence.
 */
function classerCandidats(rows, rawTarget) {
  const buckets = { entExact: [], entSub: [], conExact: [], conSub: [], fuzzy: [], superset: [], partial: [] };
  for (const p of rows || []) {
    const e = compareNames(rawTarget, p.nom_entreprise);
    if (e === 'exact') { buckets.entExact.push(p); continue; }
    if (e === 'subset') { buckets.entSub.push(p); continue; }
    const c = compareNames(rawTarget, p.nom_contact);
    if (c === 'exact') { buckets.conExact.push(p); continue; }
    if (c === 'subset') { buckets.conSub.push(p); continue; }
    if (e === 'fuzzy' || c === 'fuzzy') { buckets.fuzzy.push(p); continue; }
    if (e === 'superset' || c === 'superset') { buckets.superset.push(p); continue; }
    if (e === 'partial' || c === 'partial') buckets.partial.push(p);
  }
  for (const k of ['entExact', 'entSub', 'conExact', 'conSub']) {
    if (buckets[k].length) return { matches: buckets[k], approx: false };
  }
  if (buckets.fuzzy.length) return { matches: buckets.fuzzy, approx: true };
  if (buckets.superset.length) return { matches: buckets.superset, approx: false };
  return { matches: buckets.partial, approx: buckets.partial.length > 0 };
}

/**
 * Cherche le prospect correspondant au lead évoqué dans le vocal (une passe, base locale).
 * Priorité à l'entreprise (plus discriminant que le prénom).
 * MULTI-CLOSER : restreint aux leads DU closer (snapshot live de SA clé) — jamais la table
 * partagée entière (sinon on lierait un call au lead d'un autre closer). Fail-closed :
 * snapshot vide → aucun candidat (le filet resync ci-dessous réamorce le snapshot puis retente).
 * @param {{societe?:string, lead_evoque?:string}} analysis
 * @param {{numero?:string}} [closer] - closer courant (bucket du snapshot ; défaut '__env__')
 * @returns {Promise<{status:'unique'|'multiple'|'none', matches:Array, target:string, approx?:boolean}>}
 */
async function matchProspectOnce(analysis, closer) {
  if (!supabase) throw new Error('MATCH_UNAVAILABLE: Supabase non configuré');
  const rawTarget = (analysis && analysis.societe) || companyFromLeadEvoque(analysis && analysis.lead_evoque);
  const targetSq = squashFold(rawTarget);
  if (!targetSq || targetSq.length < 2) return { status: 'none', matches: [], target: rawTarget || '' };

  // Pas de filtre sur nom_entreprise : certains leads Snapss n'ont QUE le nom du contact
  // (ex. lead WhatsApp entrant) — ils doivent rester trouvables via le contact (étapes 3-4).
  // LECTURE PAGINÉE OBLIGATOIRE (bug réel 2026-07-27, cas « Artur de Food and Shop ») : un
  // .select() nu est plafonné à 1000 lignes par PostgREST, or la table partagée dépasse 1000 —
  // ~40 % des leads live tombaient hors de la fenêtre, ET l'ordre physique change à chaque
  // upsert de sync → matching NON-DÉTERMINISTE. fetchProspectRows = lecteur paginé de briefing
  // (code de Joachim, importé, jamais modifié).
  let data;
  try {
    const { fetchProspectRows } = require('./briefing');
    data = await fetchProspectRows('id, snapss_id, nom_entreprise, nom_contact');
  } catch (e) {
    throw new Error(`MATCH_SELECT_FAILED: ${e.message}`);
  }

  // Scope multi-closer : ne garder que les leads du snapshot live DU closer (fail-closed).
  const snap = getLiveSnapshot(closer && closer.numero);
  const liveIds = snap && snap.ids;
  const rows = (data || []).filter((r) => liveIds && r.snapss_id && liveIds.has(r.snapss_id));
  // Comparaison tolérante (match-text) : casse/accents, & ≡ and ≡ et, mots vides, ordre des
  // mots libre, typos Levenshtein (→ approx). Entreprise prioritaire sur le contact.
  const classement = classerCandidats(rows, rawTarget);
  let matches = classement.matches;

  // Affinage par prénom de contact si plusieurs et qu'on a un prénom dans lead_evoque
  if (matches.length > 1 && analysis && analysis.lead_evoque) {
    const firstName = normalize(String(analysis.lead_evoque).split(/\bde\b|\bchez\b/i)[0]);
    if (firstName) {
      const refined = matches.filter((p) => {
        const nc = normalize(p.nom_contact);
        if (!nc) return false; // contact vide : jamais par inclusion ("" ⊂ tout)
        return firstName.includes(nc) || nc.includes(firstName);
      });
      if (refined.length === 1) matches = refined;
    }
  }

  const status = matches.length === 0 ? 'none' : matches.length === 1 ? 'unique' : 'multiple';
  // Plafonne la liste affichée (un nom trop générique peut matcher des dizaines de leads).
  const truncated = matches.length > MAX_CANDIDATES;
  if (truncated) matches = matches.slice(0, MAX_CANDIDATES);
  return { status, matches, target: rawTarget || '', truncated, approx: classement.approx };
}

/**
 * matchProspectOnce + filet : si aucun match, le lead vient peut-être d'être créé dans le
 * CRM Snapss et n'est pas encore dans notre miroir (ou le snapshot du closer est vide) →
 * resync (GET /leads sous la clé DU closer) puis retry UNE fois. Cooldown par closer.
 * @param {{societe?:string, lead_evoque?:string}} analysis
 * @param {{numero?:string, apiKey?:string}} [closer] - closer courant
 * @returns {Promise<{status:'unique'|'multiple'|'none', matches:Array, target:string}>}
 */
async function matchProspect(analysis, closer) {
  const first = await matchProspectOnce(analysis, closer);
  if (first.status !== 'none' || !first.target) return first;
  const bucket = (closer && closer.numero) || '__env__';
  if (Date.now() - (_lastAutoSyncByBucket.get(bucket) || 0) < AUTO_SYNC_COOLDOWN_MS) return first;
  _lastAutoSyncByBucket.set(bucket, Date.now());
  try {
    console.log(`[snapss/matching] aucun match pour « ${first.target} » (${bucket}) — resync leads Snapss puis retry`);
    await syncLeads(closer);
    return await matchProspectOnce(analysis, closer);
  } catch (err) {
    console.error('[snapss/matching] resync failed:', err.message);
    return first;
  }
}

/** Résumé compact de l'analyse pour la confirmation. */
function summaryLine(analysis) {
  if (!analysis) return '';
  const parts = [];
  parts.push(analysis.statut_detecte || 'statut ?');
  if (analysis.temperature && analysis.temperature !== 'indetermine') parts.push(analysis.temperature);
  if (analysis.freins_detectes && analysis.freins_detectes.length) {
    parts.push('frein: ' + analysis.freins_detectes.map((c) => FRUSTRATION_LABELS[c] || c).join(', '));
  }
  return parts.join(' · ');
}

/**
 * Construit le message de confirmation WhatsApp (une seule question fusionnée).
 * @param {{status:string, matches:Array, target:string}} match
 * @param {string} summary - summaryLine(analysis)
 */
function buildConfirmationMessage(match, summary) {
  if (match.status === 'unique') {
    const p = match.matches[0];
    // approx = rapproché par tolérance de faute (Levenshtein) : on le DIT au closer.
    const approxBit = match.approx ? ' (rapprochement approximatif)' : '';
    return `\u{1F4DE} ${prospectLabel(p)}${approxBit} — ${summary}.\nJe valide ? (oui / non)`;
  }
  if (match.status === 'multiple') {
    const list = match.matches.map((p, i) => `${i + 1}. ${prospectLabel(p)}`).join('\n');
    const extra = match.truncated
      ? `\n(liste tronquée — si ton lead n'y est pas, tape « non » et donne le nom complet)`
      : '';
    return `Plusieurs leads possibles pour « ${match.target} » — ${summary} :\n${list}\nLequel ? (réponds par le numéro, ou « non »)${extra}`;
  }
  return `Aucun lead trouvé pour « ${match.target} » — ${summary}.\nDonne le nom exact de l'entreprise (ou « non » pour ne rien lier).`;
}

/**
 * Écrit calls.prospect_id = prospects.id INTERNE (jamais snapss_id). Notre base uniquement.
 * @returns {Promise<boolean>} true si la ligne a été mise à jour
 */
async function linkCallToProspect(callId, prospectId) {
  if (!supabase) throw new Error('LINK_UNAVAILABLE: Supabase non configuré');
  const { data, error } = await supabase
    .from('calls')
    .update({ prospect_id: prospectId, updated_at: new Date().toISOString() })
    .eq('id', callId)
    .select('id')
    .maybeSingle();
  if (error) throw new Error(`LINK_FAILED: ${error.message}`);
  return !!data;
}

module.exports = { matchProspect, summaryLine, buildConfirmationMessage, linkCallToProspect, prospectLabel, normalize, classerCandidats };
