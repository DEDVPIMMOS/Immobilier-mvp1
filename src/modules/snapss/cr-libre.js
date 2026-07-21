/**
 * snapss/cr-libre.js — Compte rendu HORS TUNNEL, pendant un sprint actif (tâche 4, 2026-07-21).
 *
 * EXISTANT réutilisé (rien de reconstruit) : le CR générique (calls-handler : vocal → matching
 * par nom → confirmation) fonctionne déjà hors états tunnel, mais son matching post-vocal est
 * faible (redemande le nom) et il est ambigu pendant un sprint. Ici on PRÉ-CIBLE le lead par
 * une commande texte « cr [prénom] [entreprise] » (ou « cr [téléphone] ») en réutilisant le
 * matching TOLÉRANT de redaction-command (typos, ordre des mots), puis le vocal suivant est
 * rattaché à CE lead SANS matching — exactement la mécanique éprouvée du bouton « Répondu ».
 *
 * GARANTIE SPRINT : ne lit ni n'écrit JAMAIS session.tunnel / tunnel_lead_id / compteurs —
 * le lead courant et le X/20 ne bougent pas. Le cache trieur est patché (dernier_appel_at,
 * statut si écrit) comme après un lead de sprint.
 *
 * Chaîne réutilisée : processCall (analyze.js) → linkCallToProspect → applyLocalScheduling →
 * syncConfirmedCall (garde SNAPSS_CRM_WRITE_MODE + clé DU closer) → patchCacheLead.
 */

'use strict';

const { sendTextMessage, downloadMedia } = require('../whatsapp/client');
const { getSession } = require('../whatsapp/flows');
const { saveSession } = require('../whatsapp/session-store');
const { resolveCloser, UNKNOWN_MSG } = require('./closers');
const { linkCallToProspect, prospectLabel } = require('./matching');
const { syncConfirmedCall, applyLocalScheduling } = require('./crm-sync');
const { processCall } = require('../calls/pipeline');
const { waDigits } = require('./phone');
const trieur = require('./trieur');

// « cr … » / « compte rendu … » en tête de message uniquement (pas au milieu d'une phrase).
const CR_RE = /^(?:cr|comptes?[ -]?rendus?)\b[\s:]*([^]*)$/i;
const ANNULE_RE = /^(annule[rz]?|non|stop|laisse( tomber)?)\s*[!.]*$/i;
const TTL_MS = 15 * 60 * 1000;
// États depuis lesquels « cr » peut s'armer : repos uniquement. Pendant un sprint, l'état est
// 'idle' entre deux cartes → cas d'usage couvert. Les boucles en cours (vocal Répondu attendu,
// recap, confirmation, rédaction) ne sont JAMAIS préemptées : on guide au lieu de casser.
const ETATS_REPOS = [undefined, null, '', 'idle'];

/**
 * Résolution tolérante du lead depuis le texte libre de la commande.
 * Essaie téléphone (chiffres), puis toutes les découpes « nom | entreprise » du texte
 * (resolveLead exige les deux) et garde le meilleur statut. @returns {status, matches}
 */
async function resoudreCible(reste, closer) {
  const { resolveLead } = require('./redaction-command'); // lazy : évite tout cycle de require
  const brut = reste.trim();

  // Téléphone ? (au moins 8 chiffres) → match exact sur le numéro normalisé.
  const digits = waDigits(brut);
  if (digits && brut.replace(/\D/g, '').length >= 8) {
    const { supabase } = require('../../shared/supabase');
    const { getLiveSnapshot } = require('./sync');
    const { data } = await supabase.from('prospects')
      .select('id, snapss_id, nom_entreprise, nom_contact, secteur, telephone')
      .not('telephone', 'is', null);
    const snap = getLiveSnapshot(closer && closer.numero);
    const rows = (data || []).filter((p) => snap.ids && p.snapss_id && snap.ids.has(p.snapss_id))
      .filter((p) => waDigits(p.telephone) === digits);
    if (rows.length === 1) return { status: 'exact', matches: rows };
    if (rows.length > 1) return { status: 'multiple', matches: rows.slice(0, 5) };
    return { status: 'none', matches: [] };
  }

  // Nom/entreprise : resolveLead(nom, entreprise) sur toutes les découpes du texte.
  const mots = brut.split(/\s+/).filter(Boolean);
  const essais = [[brut, brut]];
  for (let i = 1; i < Math.min(mots.length, 5); i++) {
    essais.push([mots.slice(0, i).join(' '), mots.slice(i).join(' ')]);
  }
  const rangs = { exact: 3, propose: 2, multiple: 1, none: 0 };
  let best = { status: 'none', matches: [] };
  for (const [nom, ent] of essais) {
    let r;
    try { r = await resolveLead(nom, ent, closer); } catch (e) { continue; }
    if (rangs[r.status] > rangs[best.status]) best = r;
    if (best.status === 'exact') break;
  }
  return best;
}

/**
 * Textes : commande « cr … » (depuis le repos) ET gestion de l'état armé (annuler / guide).
 * @returns {Promise<boolean>} true si consommé.
 */
async function handleCrText(from, text) {
  const t = (text || '').trim();
  const session = await getSession(from);

  // État armé : annulation, re-ciblage (« cr autre lead ») ou guide. TTL 15 min.
  if (session.state === 'attente_vocal_cr' && session.cr_lead) {
    if (!session.cr_lead.armed_at || Date.now() - session.cr_lead.armed_at > TTL_MS) {
      session.state = 'idle';
      delete session.cr_lead;
      await saveSession(from, session);
      // périmé → le texte suit son routing normal
    } else if (ANNULE_RE.test(t)) {
      session.state = 'idle';
      delete session.cr_lead;
      await saveSession(from, session);
      await sendTextMessage(from, 'OK, CR annulé. Rien n\'a été écrit.').catch(() => {});
      return true;
    } else if (CR_RE.test(t) && CR_RE.exec(t)[1].trim()) {
      // re-ciblage : retombe dans le flux commande ci-dessous
    } else {
      await sendTextMessage(from, `🎙️ J'attends ton vocal pour ${session.cr_lead.label}. (« annuler » pour sortir)`).catch(() => {});
      return true;
    }
  }

  const m = CR_RE.exec(t);
  if (!m) return false;

  // Jamais de préemption d'une boucle en cours : on guide.
  if (!ETATS_REPOS.includes(session.state) && session.state !== 'attente_vocal_cr') {
    await sendTextMessage(from, 'Termine d\'abord l\'action en cours (ou « annuler »), puis relance « cr [prénom] [entreprise] ».').catch(() => {});
    return true;
  }

  const reste = (m[1] || '').trim();
  if (!reste) {
    await sendTextMessage(from, 'Pour quel lead ? « cr [prénom] [entreprise] » ou « cr [téléphone] ». Ex : « cr Ilias El Jawariya ».').catch(() => {});
    return true;
  }

  // Écriture CRM au bout du flux → closer reconnu obligatoire (Décision 3 strict).
  const { closer } = await resolveCloser(from);
  if (!closer) { await sendTextMessage(from, UNKNOWN_MSG).catch(() => {}); return true; }

  let r;
  try { r = await resoudreCible(reste, closer); }
  catch (e) {
    console.error('[cr-libre] résolution KO:', e.message);
    await sendTextMessage(from, '⚠️ Recherche du lead impossible (voir logs). Réessaie.').catch(() => {});
    return true;
  }

  if (r.status === 'none') {
    await sendTextMessage(from, `Aucun lead trouvé pour « ${reste} ». Réessaie avec le prénom + l'entreprise, ou le téléphone.`).catch(() => {});
    return true;
  }
  if (r.status === 'multiple') {
    const liste = r.matches.slice(0, 5).map((p, i) => `${i + 1}. ${prospectLabel(p)}`).join('\n');
    await sendTextMessage(from, `Plusieurs leads possibles :\n${liste}\nPrécise : « cr [prénom] [entreprise] ».`).catch(() => {});
    return true;
  }

  const p = r.matches[0];
  session.state = 'attente_vocal_cr';
  session.cr_lead = { id: p.id, label: prospectLabel(p), armed_at: Date.now() };
  await saveSession(from, session); // ne touche à AUCUN champ tunnel_* : le sprint reste où il est
  const approx = r.status === 'propose' ? ' (match approché — « annuler » si ce n\'est pas lui)' : '';
  await sendTextMessage(from, `🎙️ CR pour ${session.cr_lead.label}${approx} — dicte ton vocal. Le sprint en cours ne bougera pas.`).catch(() => {});
  return true;
}

/**
 * Vocal reçu pendant attente_vocal_cr : rattaché au lead ciblé, SANS matching par nom.
 * Appelé par calls-handler EN AMONT du CR générique. @returns {Promise<boolean>} true si géré.
 */
async function handleCrVocal(msg, session) {
  const from = msg.from;
  const cr = session.cr_lead;
  if (!cr || !cr.armed_at || Date.now() - cr.armed_at > TTL_MS) {
    // périmé → on désarme et on laisse le vocal partir en CR générique (matching par nom)
    session.state = 'idle';
    delete session.cr_lead;
    await saveSession(from, session);
    return false;
  }

  const { closer } = await resolveCloser(from);
  if (!closer) { await sendTextMessage(from, UNKNOWN_MSG).catch(() => {}); return true; }

  const { loadProspect } = require('./tunnel'); // même lecteur que le sprint (repli migration inclus)
  let p;
  try { p = await loadProspect(cr.id); }
  catch (e) { await sendTextMessage(from, '⚠️ Souci base, redicte ton vocal.').catch(() => {}); return true; }
  if (!p) {
    session.state = 'idle';
    delete session.cr_lead;
    await saveSession(from, session);
    await sendTextMessage(from, 'Lead introuvable, CR annulé.').catch(() => {});
    return true;
  }

  let buffer;
  try { buffer = await downloadMedia(msg.audio.id); }
  catch (e) { await sendTextMessage(from, 'Échec du téléchargement du vocal, redicte.').catch(() => {}); return true; }

  let result;
  try { result = await processCall(buffer, msg.id, msg.audio?.mime_type || 'audio/ogg'); }
  catch (e) {
    await sendTextMessage(from, 'Analyse impossible, redicte (ou « annuler »).').catch(() => {});
    return true; // état conservé pour une redite
  }
  if (!result || !result.analysis) {
    await sendTextMessage(from, (result && result.feedback) || 'Vocal trop court, redicte.').catch(() => {});
    return true;
  }

  // Chaîne EXISTANTE : rattachement + planning local + écriture CRM sous la clé DU closer.
  try { await linkCallToProspect(result.callId, cr.id); } catch (e) { console.error('[cr-libre] link KO:', e.message); }
  await applyLocalScheduling(result.callId, cr.id).catch((e) => console.error('[cr-libre] scheduling KO:', e.message));
  let crmBits = '';
  let r = null;
  try {
    r = await syncConfirmedCall(result.callId, p, closer);
    crmBits = r.simulated ? ' (simulation CRM)' : (r.statutOk ? ` → ${r.statut}` : '');
  } catch (e) { crmBits = ' (⚠️ CRM voir logs)'; }
  const patch = { dernier_appel_at: new Date().toISOString() };
  if (result.analysis.rdv_datetime) patch.rdv_datetime = result.analysis.rdv_datetime;
  if (result.analysis.date_relance) patch.date_relance = result.analysis.date_relance;
  if (r && r.statut && !r.simulated) patch.statut = r.statut;
  trieur.patchCacheLead(closer, cr.id, patch);

  // Sortie : état CR effacé, le SPRINT n'a jamais été touché (aucun champ tunnel_* lu/écrit).
  session.state = 'idle';
  delete session.cr_lead;
  await saveSession(from, session);

  const bits = [`✅ CR hors sprint : ${prospectLabel(p)} traité${crmBits}.`];
  if (result.analysis.rdv_datetime) bits.push(`RDV noté : ${result.analysis.rdv_datetime.replace('T', ' ')}.`);
  else if (result.analysis.date_relance) bits.push(`Rappel noté : ${result.analysis.date_relance}.`);
  if (session.tunnel && Array.isArray(session.tunnel.ids) && session.tunnel.ids.length) {
    bits.push('Le sprint en cours n\'a pas bougé (même lead courant, même compteur).');
  }
  await sendTextMessage(from, bits.join('\n')).catch(() => {});
  return true;
}

module.exports = { handleCrText, handleCrVocal, CR_RE };
