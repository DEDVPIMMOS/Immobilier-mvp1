/**
 * matchmaker/notifier.js — Formatage + envoi alerte WhatsApp
 * Consomme la sortie de matcher.findMatchesForBien.
 */

const { sendTextMessage } = require('../whatsapp/client');

function firstName(r) {
  const { detail } = r;
  const bits = [];
  if (detail?.budget?.score) bits.push('Budget OK');
  if (detail?.pieces?.diff === 0 && r.acq) bits.push(`${r.acq.profil_social?.nb_pieces || '?'}P`);
  else if (detail?.pieces?.score > 0) bits.push(`±${detail.pieces.diff}P`);
  if (detail?.chaud) bits.push('CHAUD');
  else if (detail?.intention?.tier) bits.push(detail.intention.tier);
  const rel = (detail?.bonus?.labels || []).find(l => l.startsWith('Relance'));
  if (rel) bits.push(rel);
  return bits.join(' · ');
}

function freinPrincipal(r) {
  const acq = r.acq || {};
  const freins = [...(acq.dealbreakers || []), ...(acq.objections || [])];
  if (freins.length === 0) return null;
  return String(freins[0]);
}

function formatMatchLine(r) {
  const icon = r.score >= 70 ? '🔴' : '🟡';
  const nom = r.acq?.nom || 'Acquéreur';
  const header = `${icon} ${nom} (score ${r.score}/100)`;
  const bits = firstName(r);
  const frein = freinPrincipal(r);
  return [header, bits, frein ? `→ Frein : ${frein}` : null].filter(Boolean).join('\n');
}

/**
 * @param {Object} bien
 * @param {{fort:Array, moyen:Array}} matchs
 * @param {string} agentPhone
 */
async function notifyMatchs(bien, matchs, agentPhone) {
  if (!agentPhone || !bien) return { sent: false, reason: 'missing_args' };
  const all = [...(matchs.fort || []), ...(matchs.moyen || [])].slice(0, 5);
  if (all.length === 0) return { sent: false, reason: 'no_match' };

  const header = `🎯 Nouveau bien — ${bien.adresse}\n${all.length} acquéreur(s) correspondent :`;
  const body = all.map(formatMatchLine).join('\n\n');
  const msg = [header, body].join('\n\n');

  try {
    await sendTextMessage(agentPhone, msg);
    return { sent: true, count: all.length };
  } catch (err) {
    console.error('[matchmaker/notifier] envoi échoué:', err.message);
    return { sent: false, reason: err.message };
  }
}

/** Fiche acquéreur complète pour /notifier [nom] */
function formatFicheAcquereur(acq) {
  const lines = [`📇 *${acq.nom || 'Acquéreur'}*`];
  if (acq.telephone) lines.push(`📞 ${acq.telephone}`);
  if (acq.email) lines.push(`✉️ ${acq.email}`);
  if (acq.prix_ideal || acq.prix_max) {
    const p = [];
    if (acq.prix_ideal) p.push(`${Number(acq.prix_ideal).toLocaleString()}€ idéal`);
    if (acq.prix_max) p.push(`${Number(acq.prix_max).toLocaleString()}€ max`);
    lines.push(`💰 ${p.join(' / ')}`);
  }
  if (acq.intention_score != null) {
    const tier = acq.intention_score >= 8 ? 'CHAUD' : acq.intention_score >= 5 ? 'Tiède' : 'Froid';
    lines.push(`🌡️ ${acq.intention_score}/10 · ${tier}`);
  }
  const ps = acq.profil_social || {};
  const profilBits = [];
  if (ps.nb_pieces) profilBits.push(`${ps.nb_pieces}P`);
  if (ps.surface) profilBits.push(`${ps.surface}m²`);
  if (ps.secteur || ps.quartier) profilBits.push(`${ps.secteur || ps.quartier}`);
  if (profilBits.length) lines.push(`🏠 ${profilBits.join(' · ')}`);
  const pf = Array.isArray(acq.points_forts) ? acq.points_forts : [];
  if (pf.length) lines.push(`✅ ${pf.slice(0, 3).join(', ')}`);
  const dbs = Array.isArray(acq.dealbreakers) ? acq.dealbreakers : [];
  if (dbs.length) lines.push(`🚫 ${dbs.slice(0, 3).join(', ')}`);
  const objs = Array.isArray(acq.objections) ? acq.objections : [];
  if (objs.length) lines.push(`⚠️ ${objs.slice(0, 3).join(', ')}`);
  if (acq.date_prochaine_relance) {
    const j = Math.ceil((new Date(acq.date_prochaine_relance).getTime() - Date.now()) / 86400000);
    lines.push(`📅 Relance J${j >= 0 ? '+' : ''}${j}`);
  }
  if (acq.statut_suivi) lines.push(`📌 ${acq.statut_suivi}`);
  return lines.join('\n');
}

async function sendFicheAcquereur(acq, agentPhone) {
  if (!agentPhone || !acq) return { sent: false };
  const msg = formatFicheAcquereur(acq);
  try {
    await sendTextMessage(agentPhone, msg);
    return { sent: true };
  } catch (err) {
    console.error('[matchmaker/notifier] fiche envoi échoué:', err.message);
    return { sent: false, reason: err.message };
  }
}

module.exports = { notifyMatchs, sendFicheAcquereur, formatMatchLine, formatFicheAcquereur };
