/**
 * src/modules/cron/morning-briefing.js
 * Briefing du matin — WhatsApp 8h30 | données 100% Supabase, zéro hallucination
 */

const { supabase } = require('../../shared/supabase');
const { sendTextMessage, sendQuickReplyButtons } = require('../whatsapp/client');

/** Prénom de l'agent depuis la table agents (cherche par téléphone) */
async function getAgentPrenom(phone) {
  if (!supabase || !phone) return 'Agent';
  const suffix = phone.replace(/\D/g, '').slice(-9);
  const { data } = await supabase.from('agents').select('nom').ilike('telephone', `%${suffix}%`).limit(1);
  const nom = data?.[0]?.nom || '';
  return nom.split(' ')[0] || 'Agent';
}

/** Actions en retard + du jour, avec noms acquéreurs et adresses biens */
async function getActionsJour() {
  if (!supabase) return { retard: [], aujourdhui: [] };
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toISOString();

  const [{ data: retardRaw }, { data: aujourdhuiRaw }] = await Promise.all([
    supabase.from('actions_suivi').select('id, type_action, acquereur_id, bien_id, date_prevue')
      .eq('statut', 'a_faire').lt('date_prevue', todayStart)
      .order('date_prevue', { ascending: true }).limit(10),
    supabase.from('actions_suivi').select('id, type_action, acquereur_id, bien_id, date_prevue')
      .eq('statut', 'a_faire').gte('date_prevue', todayStart).lt('date_prevue', todayEnd)
      .order('date_prevue', { ascending: true }).limit(10),
  ]);

  const retard = retardRaw || [];
  const aujourdhui = aujourdhuiRaw || [];
  const allActions = [...retard, ...aujourdhui];
  const acqIds = [...new Set(allActions.map((a) => a.acquereur_id).filter(Boolean))];
  const bienIds = [...new Set(allActions.map((a) => a.bien_id).filter(Boolean))];

  const acqMap = {};
  const bienMap = {};
  if (acqIds.length) {
    const { data: acqs } = await supabase.from('acquereurs').select('id, nom').in('id', acqIds);
    (acqs || []).forEach((a) => { acqMap[a.id] = a.nom; });
  }
  if (bienIds.length) {
    const { data: biens } = await supabase.from('biens').select('id, adresse').in('id', bienIds);
    (biens || []).forEach((b) => { bienMap[b.id] = b.adresse; });
  }

  const enrich = (a) => ({ ...a, nom: acqMap[a.acquereur_id] || '?', adresse: bienMap[a.bien_id] || '?' });
  return { retard: retard.map(enrich), aujourdhui: aujourdhui.map(enrich) };
}

/** Acquéreurs chauds (score >= 8) sans action planifiée */
async function getChaudsSansAction() {
  if (!supabase) return [];
  const { data: chauds } = await supabase
    .from('dossiers_ab_enrichis')
    .select('acquereur_id, acquereur_nom, intention_score')
    .gte('intention_score', 8)
    .not('statut', 'in', '("perdu","compromis","archive")')
    .limit(10);
  if (!chauds || chauds.length === 0) return [];

  const ids = chauds.map((d) => d.acquereur_id).filter(Boolean);
  const { data: avecActions } = await supabase
    .from('actions_suivi').select('acquereur_id')
    .in('acquereur_id', ids).eq('statut', 'a_faire');

  const avecActionsSet = new Set((avecActions || []).map((a) => a.acquereur_id));
  return chauds.filter((d) => !avecActionsSet.has(d.acquereur_id));
}

/** Dossiers sans activité depuis 10 jours (hors perdu/compromis/archive) */
async function getDossiersInactifs() {
  if (!supabase) return [];
  const cutoff = new Date(Date.now() - 10 * 86400000).toISOString();
  const { data } = await supabase
    .from('dossiers_ab_enrichis')
    .select('acquereur_nom, bien_adresse, date_derniere_visite')
    .lt('date_derniere_visite', cutoff)
    .not('statut', 'in', '("perdu","compromis","archive")')
    .order('date_derniere_visite', { ascending: true })
    .limit(5);
  return data || [];
}

function daysAgo(dateStr) {
  return Math.floor((Date.now() - new Date(dateStr).getTime()) / 86400000);
}

const TYPE_LABELS = {
  relance: 'Relance', appel_direct: 'Appel', relance_prix: 'Relance prix',
  cr_vendeur_suivi: 'CR suivi', visite: 'Visite', contre_visite: 'Contre-visite',
};

function formatAction(a) {
  const type = TYPE_LABELS[a.type_action] || a.type_action || 'Action';
  return `- ${type} — ${a.nom} · ${a.adresse}`;
}

/** Matchs moyens (50-69) des biens créés dans les dernières 24h */
async function getMatchsMoyensRecents(agentId) {
  try {
    const { findMoyenMatchesForRecentBiens } = require('../matchmaker/matcher');
    return await findMoyenMatchesForRecentBiens(24, agentId);
  } catch (err) { console.warn('[BRIEFING] matchs moyens:', err.message); return []; }
}

/** Construit et envoie le briefing du matin */
async function runMorningBriefing() {
  const agentPhone = process.env.WHATSAPP_AGENT_PHONE;
  if (!agentPhone) { console.warn('[BRIEFING] WHATSAPP_AGENT_PHONE non configuré'); return { success: false }; }
  if (!supabase) { console.warn('[BRIEFING] Supabase non configuré'); return { success: false }; }

  // agent_id pour scoper les matchs à l'agent propriétaire du téléphone
  const suffix = agentPhone.replace(/\D/g, '').slice(-9);
  const { data: agentRow } = await supabase.from('agents').select('id').ilike('telephone', `%${suffix}%`).limit(1);
  const agentId = agentRow?.[0]?.id || null;

  const [prenom, { retard, aujourdhui }, chauds, inactifs, matchsMoyens] = await Promise.all([
    getAgentPrenom(agentPhone),
    getActionsJour(),
    getChaudsSansAction(),
    getDossiersInactifs(),
    getMatchsMoyensRecents(agentId),
  ]);

  // Journée libre
  if (retard.length === 0 && aujourdhui.length === 0 && chauds.length === 0 && inactifs.length === 0 && matchsMoyens.length === 0) {
    await sendTextMessage(agentPhone, `Bonjour ${prenom} ☀️ Journée libre — bon moment pour prospecter. 🏡`).catch(() => {});
    console.log('[BRIEFING] ✓ Journée libre envoyée');
    return { success: true, sent: 1 };
  }

  let msg = `Bonjour ${prenom} ☀️ Voici ta journée :\n`;

  if (retard.length) {
    msg += `\n🔴 EN RETARD (${retard.length})\n`;
    msg += retard.slice(0, 5).map(formatAction).join('\n') + '\n';
  }

  if (aujourdhui.length) {
    msg += `\n📋 AUJOURD'HUI (${aujourdhui.length})\n`;
    msg += aujourdhui.slice(0, 5).map(formatAction).join('\n') + '\n';
  }

  if (chauds.length) {
    msg += `\n🔥 CHAUDS SANS RELANCE (${chauds.length})\n`;
    msg += chauds.slice(0, 3).map((d) => `- ${d.acquereur_nom} · ${d.intention_score}/10`).join('\n') + '\n';
  }

  if (inactifs.length) {
    msg += `\n🕐 INACTIFS 10J+ (${inactifs.length})\n`;
    msg += inactifs.map((d) => {
      const j = d.date_derniere_visite ? ` · il y a ${daysAgo(d.date_derniere_visite)}j` : '';
      return `- ${d.acquereur_nom} · ${d.bien_adresse || '?'}${j}`;
    }).join('\n') + '\n';
  }

  if (matchsMoyens.length) {
    const nbTotal = matchsMoyens.reduce((s, m) => s + m.matchs.length, 0);
    msg += `\n🟡 MATCHS MOYENS — nouveaux biens 24h (${nbTotal})\n`;
    msg += matchsMoyens.slice(0, 3).map(({ bien, matchs }) => {
      const top = matchs.slice(0, 2).map(r => `${r.acq.nom} ${r.score}`).join(', ');
      return `- ${bien.adresse} → ${top}`;
    }).join('\n') + '\n';
  }

  // Tronquer si trop long (WhatsApp limite ~4096 chars)
  if (msg.length > 3800) msg = msg.slice(0, 3800) + '\n… voir le dashboard pour la suite.';

  try {
    await sendTextMessage(agentPhone, msg);
    await sendQuickReplyButtons(agentPhone, 'Navigation :', [
      { id: 'voir_dashboard', title: 'Voir le dashboard' },
    ]).catch(() => {});
    console.log(`[BRIEFING] ✓ Envoyé — ${retard.length} retards, ${aujourdhui.length} auj, ${chauds.length} chauds, ${inactifs.length} inactifs, ${matchsMoyens.length} nvx biens matchs`);
    return { success: true, sent: 1 };
  } catch (err) {
    console.error('[BRIEFING] ✗ Envoi échoué:', err.message);
    return { success: false, error: err.message };
  }
}

module.exports = { runMorningBriefing };
