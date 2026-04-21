/**
 * services/whatsapp-scheduler.js
 * Scheduler : vérifie les actions de relance dues et les envoie sur WhatsApp
 */

const { supabase } = require('../../shared/supabase');
const { sendTextMessage, sendQuickReplyButtons } = require('./client');
const { groqFetch } = require('../../shared/helpers');
const errorLog = require('../../shared/error-logger');

const MAX_PER_RUN = 5;
const CHECK_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Génère un texte de relance court via Groq 8b-instant
 */
async function generateQuickRelance(nomAcquereur, adresse, typeAction, argumentaire) {
  const GROQ_API_KEY = process.env.GROQ_API_KEY;
  if (!GROQ_API_KEY) throw new Error('GROQ_FAIL: GROQ_API_KEY manquante');

  const prompt = `Tu es un agent immobilier. Rédige une relance courte (60-100 mots) pour un acquéreur.

Acquéreur : ${nomAcquereur}
Bien : ${adresse}
Type : ${typeAction === 'cr_vendeur' ? 'CR de suivi pour le propriétaire' : 'Relance acquéreur'}
Contexte : ${argumentaire || 'Relance post-visite standard'}

Consignes :
- Ton chaleureux, professionnel
- Commencer par le prénom/nom si disponible
- Call-to-action clair
- Pas de "Cordialement" générique
- Max 100 mots`;

  const res = await groqFetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${GROQ_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'llama-3.1-8b-instant',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.4,
      max_tokens: 400,
    }),
  });

  if (!res.ok) throw new Error('GROQ_FAIL: HTTP ' + res.status);
  const data = await res.json();
  const text = (data.choices?.[0]?.message?.content || '').trim();
  if (!text) throw new Error('GROQ_FAIL: réponse vide');
  return text;
}

/**
 * Vérifie et envoie les relances dues
 */
async function getAgentPhones() {
  if (!supabase) return [];
  try {
    const { data } = await supabase.from('agents').select('id, whatsapp_phone').not('whatsapp_phone', 'is', null);
    return (data || []).filter(a => a.whatsapp_phone);
  } catch (_) { return []; }
}

async function checkAndSendRelances() {
  if (!supabase) return;

  console.log('[Scheduler] Vérification relances...');

  try {
    // Résoudre les agents (multi-agent ou fallback)
    const agents = await getAgentPhones();
    const targets = agents.length > 0
      ? agents.map(a => ({ agentId: a.id, phone: a.whatsapp_phone.replace(/^\+/, '') }))
      : [{ agentId: null, phone: process.env.AGENT_PHONE || '33626908069' }];

    for (const target of targets) {
      const now = new Date().toISOString();
      let q = supabase
        .from('actions_suivi')
        .select('id, acquereur_id, bien_id, type_action, argumentaire, note, delai')
        .eq('statut', 'a_faire')
        .lte('date_prevue', now)
        .in('type_action', ['relance', 'cr_vendeur', 'cr_vendeur_suivi'])
        .order('date_prevue', { ascending: true })
        .limit(MAX_PER_RUN);
      if (target.agentId) q = q.eq('agent_id', target.agentId);

      const { data: actions, error } = await q;
      if (error) { console.error(`[Scheduler] ✗ Query actions (${target.phone}):`, error.message); continue; }
      if (!actions || actions.length === 0) { console.log(`[Scheduler] Aucune relance due (${target.phone}).`); continue; }

      console.log(`[Scheduler] ${actions.length} relance(s) pour ${target.phone}`);

      // Batch-fetch acquéreurs + biens
      const acqIds = [...new Set(actions.map(a => a.acquereur_id).filter(Boolean))];
      const bienIds = [...new Set(actions.map(a => a.bien_id).filter(Boolean))];
      const acqMap = {};
      const bienMap = {};
      if (acqIds.length > 0) {
        const { data: acqs } = await supabase.from('acquereurs').select('id, nom').in('id', acqIds);
        (acqs || []).forEach(a => { acqMap[a.id] = a.nom; });
      }
      if (bienIds.length > 0) {
        const { data: biens } = await supabase.from('biens').select('id, adresse').in('id', bienIds);
        (biens || []).forEach(b => { bienMap[b.id] = b.adresse; });
      }

      for (const action of actions) {
        try {
          await processAction(action, acqMap, bienMap, target.phone);
        } catch (err) {
          if (err.message && err.message.startsWith('GROQ_FAIL')) {
            const { error: errUpd1 } = await supabase.from('actions_suivi').update({ statut: 'erreur_groq' }).eq('id', action.id);
            if (errUpd1) console.error('[SCHEDULER] ✗ update statut erreur_groq:', errUpd1.message);
            errorLog('scheduler_groq_fail', { action_id: action.id, acquereur_id: action.acquereur_id, error: err.message });
            console.error(`[Scheduler] ✗ GROQ_FAIL action ${action.id}: ${err.message}`);
          } else {
            console.error(`[Scheduler] ✗ Action ${action.id}:`, err.message);
          }
        }
      }
    }
  } catch (err) {
    console.error('[Scheduler] ✗ Erreur globale:', err.message);
  }
}

/**
 * Traite une action individuelle : récupère contexte, génère relance, envoie WhatsApp
 */
async function processAction(action, acqMap, bienMap, agentPhone) {
  // Utiliser les maps batch-fetchées (pas de SELECT par action)
  let nomAcquereur = (acqMap && acqMap[action.acquereur_id]) || 'Acquéreur';
  let adresse = (bienMap && bienMap[action.bien_id]) || 'Adresse inconnue';

  if (action.bien_id && adresse === 'Adresse inconnue') {
    const { data: bien } = await supabase
      .from('biens').select('adresse').eq('id', action.bien_id).single();
    if (bien?.adresse) adresse = bien.adresse;
  }

  // 1. Verrouiller : statut → 'en_cours' AVANT tout envoi
  const { error: errUpd2 } = await supabase.from('actions_suivi')
    .update({ statut: 'en_cours' })
    .eq('id', action.id);
  if (errUpd2) console.error('[SCHEDULER] ✗ update statut en_cours:', errUpd2.message);

  // 2. Générer la relance (throw si Groq échoue)
  const texteRelance = await generateQuickRelance(
    nomAcquereur, adresse, action.type_action, action.argumentaire || action.note,
  );

  // 3. Construire et envoyer le message WhatsApp
  const typeLabel = action.type_action === 'cr_vendeur' || action.type_action === 'cr_vendeur_suivi'
    ? 'CR vendeur' : 'Relance acquéreur';
  const msg = `📬 *Relance à envoyer*\n\n*${nomAcquereur} × ${adresse}*\n\nType : ${typeLabel}${action.delai ? ' (' + action.delai + ')' : ''}\n\n${texteRelance}`;

  try {
    await sendTextMessage(agentPhone, msg);
    await sendQuickReplyButtons(agentPhone, 'Action ?', [
      { id: `rl_send_${action.id}`, title: 'Envoyer' },
      { id: `rl_edit_${action.id}`, title: 'Modifier' },
      { id: `rl_skip_${action.id}`, title: 'Ignorer' },
    ]);

    // 4. Succès → statut 'envoyee_wa'
    const { error: errUpd3 } = await supabase.from('actions_suivi')
      .update({ statut: 'envoyee_wa' })
      .eq('id', action.id);
    if (errUpd3) console.error('[SCHEDULER] ✗ update statut envoyee_wa:', errUpd3.message);
  } catch (waErr) {
    // 5. Échec WhatsApp → rollback statut 'a_faire'
    console.error(`[Scheduler] ✗ WhatsApp échoué pour ${action.id}:`, waErr.message);
    const { error: errUpd4 } = await supabase.from('actions_suivi')
      .update({ statut: 'a_faire' })
      .eq('id', action.id);
    if (errUpd4) console.error('[SCHEDULER] ✗ update statut rollback a_faire:', errUpd4.message);
    throw waErr;
  }

  console.log(`[Scheduler] ✅ Relance envoyée : ${nomAcquereur} × ${adresse} (${action.type_action})`);
}

/**
 * Gère les boutons de réponse relance
 */
async function handleRelanceButton(from, buttonId) {
  const actionId = buttonId.replace(/^rl_(send|edit|skip)_/, '');
  const action_type = buttonId.startsWith('rl_send_') ? 'send'
    : buttonId.startsWith('rl_edit_') ? 'edit'
    : buttonId.startsWith('rl_skip_') ? 'skip' : null;

  if (!action_type || !actionId) return false;

  // Retrouver l'action par UUID complet
  const { data: action } = await supabase
    .from('actions_suivi').select('id, acquereur_id, bien_id')
    .eq('id', actionId).maybeSingle();

  if (!action) {
    await sendTextMessage(from, 'Action introuvable.').catch(() => {});
    return true;
  }

  if (action_type === 'send') {
    const { error: errUpd5 } = await supabase.from('actions_suivi').update({ statut: 'fait', resultat: 'envoyée via WhatsApp' }).eq('id', action.id);
    if (errUpd5) console.error('[SCHEDULER] ✗ update statut fait:', errUpd5.message);
    await sendTextMessage(from, '✅ Relance marquée comme envoyée !').catch(() => {});
  }

  if (action_type === 'edit') {
    await sendTextMessage(from, 'Envoie ta version modifiée en texte ou vocal.').catch(() => {});
  }

  if (action_type === 'skip') {
    // Reporter : marquer reporte + créer J+3
    const { error: errUpd6 } = await supabase.from('actions_suivi').update({ statut: 'reporte' }).eq('id', action.id);
    if (errUpd6) console.error('[SCHEDULER] ✗ update statut reporte:', errUpd6.message);

    const j3 = new Date();
    j3.setDate(j3.getDate() + 3);
    const { error: errIns1 } = await supabase.from('actions_suivi').insert({
      acquereur_id: action.acquereur_id,
      bien_id: action.bien_id,
      type: 'relance',
      type_action: 'relance',
      statut: 'a_faire',
      date_prevue: j3.toISOString(),
      note: 'Relance reportée depuis WhatsApp',
      delai: 'J+3',
    });
    if (errIns1) console.error('[SCHEDULER] ✗ insert relance reportee:', errIns1.message);

    await sendTextMessage(from, `⏭️ Relance ignorée et reportée au ${j3.toLocaleDateString('fr-FR')}.`).catch(() => {});
  }

  return true;
}

/**
 * Démarre le scheduler
 */
function startScheduler() {
  if (!supabase) {
    console.warn('[Scheduler] Supabase non configuré, scheduler désactivé');
    return;
  }

  console.log(`[Scheduler] Démarré — vérification toutes les ${CHECK_INTERVAL_MS / 1000}s`);

  // Première exécution après 30s (laisser le serveur démarrer)
  setTimeout(() => {
    checkAndSendRelances().catch((err) =>
      console.error('[Scheduler] ✗ Première exécution échouée:', err.message),
    );
  }, 30000);

  // Puis toutes les 5 minutes
  setInterval(() => {
    checkAndSendRelances().catch((err) =>
      console.error('[Scheduler] ✗ Exécution échouée:', err.message),
    );
  }, CHECK_INTERVAL_MS);
}

module.exports = { startScheduler, handleRelanceButton, checkAndSendRelances };
