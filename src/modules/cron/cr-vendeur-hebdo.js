/**
 * cr-vendeur-hebdo.js — CR vendeur automatique hebdomadaire
 * CRON : GET /api/cron/cr-vendeur-hebdo (dimanche 18h Paris → "0 16 * * 0" UTC)
 * Pour chaque bien actif, génère un rapport pour le propriétaire et l'envoie à l'agent.
 */

const { supabase } = require('../../shared/supabase');
const { sendTextMessage, sendQuickReplyButtons } = require('../whatsapp/client');
const { groqFetch, sanitizeForPrompt } = require('../../shared/helpers');
const { callGroq, extractContent } = require('../../shared/groq-client');
const errorLog = require('../../shared/error-logger');

const MAX_BIENS = 15;
const GROQ_DELAY_MS = 500;

// Cache rapports générés pour handler "Modifier" (TTL 48h)
const _rapports = new Map();
const RAPPORT_TTL = 48 * 60 * 60 * 1000;
setInterval(() => {
  const cutoff = Date.now() - RAPPORT_TTL;
  for (const [k, v] of _rapports) { if (v.ts < cutoff) _rapports.delete(k); }
}, 60 * 60 * 1000);

const SYSTEM_PROMPT = `Tu es le directeur commercial d'une agence immobilière haut de gamme.
Tu rédiges un rapport hebdomadaire pour le propriétaire d'un bien en vente.
RÈGLES :
- Ton professionnel mais chaleureux
- Commencer par "Bonjour [nom_proprio]"
- Résumer l'activité de la semaine en 3-5 phrases
- Si visites → détailler les retours positifs d'abord
- Si frein récurrent → le mentionner avec une solution en cours
- Si aucune visite → rassurer (marché, stratégie, prochaines actions)
- Terminer par la prochaine étape concrète
- 100-200 mots max
- Signer avec le nom de l'agent
INTERDIT :
- Mentionner les scores numériques
- Nommer les acquéreurs (confidentialité)
- Dire "n'hésitez pas"
- Être alarmiste si peu de visites`;

async function runCrVendeurHebdo() {
  if (!supabase) return { success: false, sent: 0, error: 'Supabase non configuré' };
  const agentPhone = (process.env.WHATSAPP_AGENT_PHONE || '').trim();
  if (!agentPhone) return { success: false, sent: 0, error: 'WHATSAPP_AGENT_PHONE manquant' };

  // 1. Biens actifs avec au moins 1 dossier_ab
  const { data: dossiersRaw } = await supabase
    .from('dossiers_ab').select('bien_id').not('bien_id', 'is', null);
  if (!dossiersRaw || dossiersRaw.length === 0) return { success: true, sent: 0 };

  const bienIds = [...new Set(dossiersRaw.map(d => d.bien_id))];
  const { data: biens } = await supabase
    .from('biens').select('id, adresse, prix').in('id', bienIds);
  if (!biens || biens.length === 0) return { success: true, sent: 0 };

  const now = new Date();
  const weekAgo = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
  const twoWeeksAgo = new Date(now - 14 * 24 * 60 * 60 * 1000).toISOString();

  // 2. Collecter données par bien
  const biensData = [];
  for (const bien of biens) {
    const [dossiersRes, visitesRes, visitesPrevRes, actionsRes] = await Promise.all([
      supabase.from('dossiers_ab').select('intention_score, statut, points_forts, points_faibles')
        .eq('bien_id', bien.id),
      supabase.from('timeline_events').select('id')
        .eq('bien_id', bien.id).gte('created_at', weekAgo),
      supabase.from('timeline_events').select('id')
        .eq('bien_id', bien.id).gte('created_at', twoWeeksAgo).lt('created_at', weekAgo),
      supabase.from('actions_suivi').select('type_action')
        .eq('bien_id', bien.id).neq('statut', 'fait'),
    ]);

    const dossiers = dossiersRes.data || [];
    const visitesWeek = (visitesRes.data || []).length;
    const visitesPrev = (visitesPrevRes.data || []).length;
    const visitesTotal = dossiers.length;

    // Proprio depuis premier job lié
    const { data: job } = await supabase.from('jobs')
      .select('input_meta_json').eq('bien_id', bien.id)
      .order('created_at', { ascending: true }).limit(1).maybeSingle();
    const nomProprio = job?.input_meta_json?.nom_proprietaire || null;

    // Top acquéreur
    const topAcq = dossiers.reduce((best, d) =>
      (d.intention_score || 0) > (best.intention_score || 0) ? d : best, { intention_score: 0 });

    // Freins récurrents
    const freins = dossiers.flatMap(d => Array.isArray(d.points_faibles) ? d.points_faibles : []);
    const freinCount = {};
    freins.forEach(f => { const k = String(f).slice(0, 80); freinCount[k] = (freinCount[k] || 0) + 1; });
    const freinPrincipal = Object.entries(freinCount).sort((a, b) => b[1] - a[1])[0]?.[0] || null;

    // Points forts récurrents
    const forts = dossiers.flatMap(d => Array.isArray(d.points_forts) ? d.points_forts : []);
    const fortCount = {};
    forts.forEach(f => { const k = String(f).slice(0, 80); fortCount[k] = (fortCount[k] || 0) + 1; });
    const topFort = Object.entries(fortCount).sort((a, b) => b[1] - a[1])[0]?.[0] || null;

    const scoreMoyen = dossiers.length > 0
      ? Math.round(dossiers.reduce((s, d) => s + (d.intention_score || 0), 0) / dossiers.length * 10) / 10
      : 0;

    biensData.push({
      bien, nomProprio, visitesWeek, visitesPrev, visitesTotal,
      topScore: topAcq.intention_score || 0, topStatut: topAcq.statut || 'inconnu',
      freinPrincipal, topFort, scoreMoyen,
      actionsEnCours: (actionsRes.data || []).map(a => a.type_action),
    });
  }

  // Trier par visites (les plus actifs en premier), limiter
  biensData.sort((a, b) => b.visitesWeek - a.visitesWeek);
  const selection = biensData.slice(0, MAX_BIENS);

  const agentPrenom = process.env.WHATSAPP_AGENT_PRENOM || 'Votre agent';
  let sent = 0;

  for (const d of selection) {
    const proprio = d.nomProprio || 'Cher propriétaire';
    const userPrompt = `Bien : ${d.bien.adresse}, prix ${(d.bien.prix || 0).toLocaleString()}€
Propriétaire : ${proprio}
Agent : ${agentPrenom}
Cette semaine :
- ${d.visitesWeek} visite(s) (total : ${d.visitesTotal})
- Retours positifs : ${d.topFort || 'aucun retour spécifique'}
- Frein identifié : ${d.freinPrincipal || 'aucun frein notable'}
- Acquéreur le plus avancé : score ${d.topScore}/10, stade ${d.topStatut}
- Semaine précédente : ${d.visitesPrev} visites
Actions en cours : ${d.actionsEnCours.length > 0 ? d.actionsEnCours.join(', ') : 'aucune'}`;

    try {
      const data = await callGroq(
        [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: sanitizeForPrompt(userPrompt, 2000) }],
        { temperature: 0.3, max_tokens: 600, module: 'cr-vendeur-hebdo' },
      );
      const rapport = extractContent(data);
      if (!rapport) continue;

      // Cache pour handler "Modifier"
      _rapports.set(d.bien.id, { rapport, ts: Date.now(), nomProprio: proprio, adresse: d.bien.adresse });

      const msg = `${agentPrenom}, voici le rapport hebdo pour *${d.bien.adresse}* :\n\n${rapport}`;
      await sendTextMessage(agentPhone, msg);
      await sendQuickReplyButtons(agentPhone, 'Que faire ?', [
        { id: `crvendeur_send_${d.bien.id}`, title: 'Envoyer au proprio' },
        { id: `crvendeur_edit_${d.bien.id}`, title: 'Modifier' },
        { id: `crvendeur_skip_${d.bien.id}`, title: 'Pas cette semaine' },
      ]);
      sent++;
    } catch (err) {
      errorLog.log('cr-vendeur-hebdo', err);
    }

    // Rate limit Groq
    if (sent < selection.length) await new Promise(r => setTimeout(r, GROQ_DELAY_MS));
  }

  console.log(`[CR-Hebdo] Terminé — ${sent}/${selection.length} rapports envoyés`);
  return { success: true, sent, total: selection.length };
}

module.exports = { runCrVendeurHebdo, _rapports };
