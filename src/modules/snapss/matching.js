/**
 * snapss/matching.js — Rattache un call au bon prospect (CONTEXT §1bis, §2).
 * Matching par entreprise (insensible casse/accents), construction du message de confirmation,
 * et écriture de calls.prospect_id (= prospects.id INTERNE, jamais snapss_id).
 * AUCUNE écriture vers l'API Snapss ici — uniquement notre base.
 */

const { supabase } = require('../../shared/supabase');
const { syncLeads } = require('./sync');

const MAX_CANDIDATES = 8; // au-delà, on tronque la liste affichée (nom trop générique)

// Filet anti « lead pas encore syncé » : sur un match vide, on resynchronise depuis l'API
// Snapss puis on retente UNE fois. Cooldown pour ne pas marteler l'API sur des noms bidons.
let _lastAutoSyncAt = 0;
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

/** Forme compacte pour comparaison : normalisée SANS espaces ("UNICARouen" ≡ "unica rouen"). */
function squash(s) {
  return normalize(s).replace(/ /g, '');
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
 * Cherche le prospect correspondant au lead évoqué dans le vocal (une passe, base locale).
 * Priorité à l'entreprise (plus discriminant que le prénom).
 * @param {{societe?:string, lead_evoque?:string}} analysis
 * @returns {Promise<{status:'unique'|'multiple'|'none', matches:Array, target:string}>}
 */
async function matchProspectOnce(analysis) {
  if (!supabase) throw new Error('MATCH_UNAVAILABLE: Supabase non configuré');
  const rawTarget = (analysis && analysis.societe) || companyFromLeadEvoque(analysis && analysis.lead_evoque);
  const targetSq = squash(rawTarget);
  if (!targetSq || targetSq.length < 2) return { status: 'none', matches: [], target: rawTarget || '' };

  // Pas de filtre sur nom_entreprise : certains leads Snapss n'ont QUE le nom du contact
  // (ex. lead WhatsApp entrant) — ils doivent rester trouvables via le contact (étapes 3-4).
  const { data, error } = await supabase
    .from('prospects')
    .select('id, snapss_id, nom_entreprise, nom_contact');
  if (error) throw new Error(`MATCH_SELECT_FAILED: ${error.message}`);

  const rows = data || [];
  // 1) égalité exacte compacte — insensible casse/accents/ESPACES ("Unica Rouen" ≡ "UNICARouen")
  let matches = rows.filter((p) => squash(p.nom_entreprise) === targetSq);
  // 2) sinon, sous-chaîne compacte dans un sens ou l'autre. Exige >= 4 car des DEUX côtés :
  //    un nom vide/trop court en base ("" ⊂ tout) ne doit JAMAIS matcher par inclusion.
  if (matches.length === 0 && targetSq.length >= 4) {
    matches = rows.filter((p) => {
      const ne = squash(p.nom_entreprise);
      if (ne.length < 4) return false;
      return ne.includes(targetSq) || targetSq.includes(ne);
    });
  }
  // 3) sinon, égalité exacte sur le CONTACT (Arthur dicte le nom de la personne quand
  //    le lead n'a pas d'entreprise : « Zimouche » → nom_contact "Zimouche")
  if (matches.length === 0) {
    matches = rows.filter((p) => squash(p.nom_contact) === targetSq);
  }
  // 4) sinon, sous-chaîne compacte sur le contact (mêmes gardes >= 4 des deux côtés)
  if (matches.length === 0 && targetSq.length >= 4) {
    matches = rows.filter((p) => {
      const nc = squash(p.nom_contact);
      if (nc.length < 4) return false;
      return nc.includes(targetSq) || targetSq.includes(nc);
    });
  }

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
  return { status, matches, target: rawTarget || '', truncated };
}

/**
 * matchProspectOnce + filet : si aucun match, le lead vient peut-être d'être créé dans le
 * CRM Snapss et n'est pas encore dans notre miroir → resync (GET /leads) puis retry UNE fois.
 * @param {{societe?:string, lead_evoque?:string}} analysis
 * @returns {Promise<{status:'unique'|'multiple'|'none', matches:Array, target:string}>}
 */
async function matchProspect(analysis) {
  const first = await matchProspectOnce(analysis);
  if (first.status !== 'none' || !first.target) return first;
  if (Date.now() - _lastAutoSyncAt < AUTO_SYNC_COOLDOWN_MS) return first;
  _lastAutoSyncAt = Date.now();
  try {
    console.log(`[snapss/matching] aucun match pour « ${first.target} » — resync leads Snapss puis retry`);
    await syncLeads();
    return await matchProspectOnce(analysis);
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
    return `\u{1F4DE} ${prospectLabel(p)} — ${summary}.\nJe valide ? (oui / non)`;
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

module.exports = { matchProspect, summaryLine, buildConfirmationMessage, linkCallToProspect, prospectLabel, normalize };
