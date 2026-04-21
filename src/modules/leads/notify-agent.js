/**
 * notify-agent.js — Notification WhatsApp à l'agent quand un lead arrive
 *
 * Appelé après persistLead + scoreLead + findBiensForAcquereur.
 * Skip silencieux si AGENT_PHONE absent ou client WhatsApp indisponible.
 */

const { sendTextMessage } = require('../whatsapp/client');

function fmtBudget(n) {
  if (!n || !Number.isFinite(n)) return '?';
  if (n >= 1000000) return `${(n / 1000000).toFixed(1).replace('.0', '')}M€`;
  if (n >= 1000) return `${Math.round(n / 1000)}k€`;
  return `${n}€`;
}

/**
 * @param {Object} args
 * @param {Object} args.fiche       - lead parsé
 * @param {Object} args.persist     - { acquereur_id, merged, existing_nom }
 * @param {Object} args.scoreInfo   - { score, label } depuis scoreLead
 * @param {Object} args.matches     - { fort, moyen } depuis findBiensForAcquereur
 * @param {string} [args.canal]     - 'email' ou 'vocal'
 * @returns {Promise<{sent:boolean, reason?:string, id?:string}>}
 */
async function notifyAgentOfNewLead({ fiche, persist, scoreInfo, matches, canal = 'email' }) {
  const agentPhone = process.env.AGENT_PHONE;
  if (!agentPhone) return { sent: false, reason: 'no_agent_phone' };

  const portail = fiche.portail_source || 'inconnu';
  const nom = fiche.nom || 'lead anonyme';
  const tel = fiche.telephone || '?';
  const bien = fiche.bien_adresse || fiche.bien_reference || '—';
  const budget = fmtBudget(fiche.budget_estime);
  const label = scoreInfo?.label || 'TIÈDE';
  const icon = canal === 'vocal' ? '🎙️' : '📩';
  const header = persist.merged
    ? `${icon} Lead ${canal} [${portail}] — DOSSIER EXISTANT`
    : `${icon} Nouveau lead ${canal} [${portail}]`;

  const lines = [
    header,
    `👤 ${nom} | 📞 ${tel}`,
    `🏠 ${bien}`,
    `💰 Budget estimé : ${budget}`,
    `⭐ Score automatique : ${label}`,
    canal === 'email' ? '→ Reply wa.me envoyé. Elle attend ton contact.' : '→ Fiche créée depuis ton vocal.',
  ];

  if (persist.merged && persist.existing_nom) {
    lines.push(`ℹ️ Lead déjà en base sous "${persist.existing_nom}". Dossier mis à jour.`);
  }

  const nbFort = matches?.fort?.length || 0;
  const nbMoyen = matches?.moyen?.length || 0;
  if (nbFort > 0) {
    lines.push(`🎯 ${nbFort} bien${nbFort > 1 ? 's' : ''} correspond${nbFort > 1 ? 'ent' : ''} (match fort) dans ta base`);
  } else if (nbMoyen > 0) {
    lines.push(`🎯 ${nbMoyen} bien${nbMoyen > 1 ? 's' : ''} correspondent partiellement`);
  }

  try {
    const to = String(agentPhone).replace(/\D/g, '');
    const res = await sendTextMessage(to, lines.join('\n'));
    return { sent: true, id: res?.messages?.[0]?.id || null };
  } catch (err) {
    console.warn('[LEADS notify] send fail:', err.message);
    return { sent: false, reason: err.message };
  }
}

module.exports = { notifyAgentOfNewLead };
