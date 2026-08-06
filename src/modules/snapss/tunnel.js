/**
 * snapss/tunnel.js — Tunnel d'appels séquentiel (cœur utilisateur).
 *
 * "go [N]" déroule N leads de la file du trieur (bloc 2) un par un. Pour chaque lead :
 * affichage (nom, tel cliquable, statut/metier, DERNIÈRE vraie note via GET /leads/:id) + 3 boutons.
 *   - Répondu → pose l'état attente_vocal_repondu + tunnel_lead_id → le vocal suivant est rattaché
 *     à CE lead (PAS de matching par nom, cf. handleCallAudio) → analyse → CRM → recap → lead suivant.
 *   - NRP → incrémente NRP_1→2→3 (plancher NRP_3), écrit au CRM, lead suivant.
 *   - Autre… → envoie un 2e message à 3 boutons (Passer / Perdu / Lien) pour le MÊME lead
 *     (leadId porté dans l'id du bouton, comme le menu principal — aucun état serveur en plus) :
 *       · Passer → le lead redescend en fin de file du sprint, aucun changement, lead suivant.
 *       · Perdu  → écrit le statut PERDU au CRM (sans formulaire ni justification), lead suivant.
 *       · Lien   → envoie la liste des liens Snapss (essai/Stripe/promo, snapss/liens.js) ;
 *                  le sprint ne bouge PAS (le lead courant reste cliquable au-dessus).
 *     (« Retour » remplacé par « Lien » le 2026-07-27 : le message principal reste visible dans
 *      le chat, « Retour » ne servait quasi jamais. Le handler retour reste actif pour les
 *      anciens messages encore affichés.)
 * Fin : "Sprint fini. X répondus, Y NRP, W perdus, Z passés."
 *
 * ISOLÉ : ne touche PAS le code de Joachim (briefing.js/assistant.js). Se branche via routes.js
 * (texte), button-handlers.js (boutons) et un unique check en tête de handleCallAudio (vocal).
 * TTL session 2h géré par session-store : si "Répondu" puis pas de vocal en 2h, l'état se perd
 * proprement (le vocal repart en CR normal), aucun blocage.
 */

const { supabase } = require('../../shared/supabase');
const { sendTextMessage, sendQuickReplyButtons, downloadMedia } = require('../whatsapp/client');
const { getSession } = require('../whatsapp/flows');
const { saveSession } = require('../whatsapp/session-store');
const trieur = require('./trieur');
const { snapssGet } = require('./client');
const { resolveStatut, resolveNrpClick, applyLocalScheduling, syncConfirmedCall, writeStatut } = require('./crm-sync');
const { linkCallToProspect, prospectLabel } = require('./matching');
const { processCall } = require('../calls/pipeline');
const { resolveCloser, UNKNOWN_MSG } = require('./closers');
const { parseGo, filtrerFile, filtreParKey, fenetresLabel } = require('./sprint-filtre');
const { frustrationCodes, frustrationLabels } = require('./frustrations');
const { fmtRdvJourHeure, fmtRdvRateJour, parisDayStr } = require('./rdv-time');
const { fmtTelephone } = require('./phone');
const { metierAffiche } = require('../../data/snapss-catalog');

// Le parsing de « go [N] [filtre] » vit dans sprint-filtre.parseGo (source unique).
// STOP : « stop », « stop sprint », « arrête (le) sprint »… — arrêt propre du sprint en cours.
const STOP_RE = /^(stop|stoppe|arr[êe]te[rz]?)(\s+(le\s+|ce\s+)?sprint)?\s*[!.?]*$/i;
const YES_RE = /^\s*(oui|ok|yes|ouais|carr[ée]ment|vas.?y|go)\s*[!.]*\s*$/i;
const NO_RE = /^\s*(non|nan|no|pas besoin|laisse)\s*[!.]*\s*$/i;
const MAX_SPRINT = 100;

/**
 * MULTI-CLOSER : résout le closer (clé API + nom) depuis son numéro WhatsApp.
 * null → numéro non reconnu : on prévient l'utilisateur et l'appelant DOIT s'arrêter
 * (aucun lead, aucune écriture — Décision 3 strict). Le closer se re-résout depuis `from`
 * à chaque entrée : la clé API n'est JAMAIS stockée en session.
 */
async function requireCloser(from) {
  const { closer } = await resolveCloser(from);
  if (!closer) { await sendTextMessage(from, UNKNOWN_MSG).catch(() => {}); return null; }
  return closer;
}

// ------------------------------------------------------------------ data

async function loadProspect(id) {
  if (!supabase || !id) return null;
  const base = 'id, snapss_id, nom_entreprise, nom_contact, secteur, telephone, statut, metier, segment, frustrations, rdv_datetime, date_relance';
  let res = await supabase.from('prospects').select(`${base}, date_dernier_suivi_gagne`).eq('id', id).maybeSingle();
  if (res.error && /date_dernier_suivi_gagne/i.test(res.error.message || '')) {
    // Migration 025 pas encore appliquée → repli sans la colonne (rotation GAGNE inerte d'ici là).
    res = await supabase.from('prospects').select(base).eq('id', id).maybeSingle();
  }
  if (res.error) throw new Error('DB prospects: ' + res.error.message); // erreur transitoire ≠ lead disparu
  return res.data || null;
}

/** Nb de leads TERMINÉS (répondu + nrp + perdu + suivi). Sert au compteur et à la fin de sprint (les "passer" ne comptent pas). */
function doneCount(t) { return (t.counts.repondu || 0) + (t.counts.nrp || 0) + (t.counts.perdu || 0) + (t.counts.suivi || 0); }

/**
 * GET /leads/:id (clé du closer) → detail brut { lead, notes, deal } ou null si échec/absent.
 * UN SEUL appel réseau qui sert À LA FOIS la dernière note ET les frustrations (piggyback — 0 appel
 * en plus pour les frustrations). Ne lève jamais : un échec est loggé (suivi du taux de succès du
 * fetch) et ne bloque JAMAIS l'envoi du message de sprint.
 */
async function fetchLeadDetail(snapssId, closer) {
  if (!snapssId) return null;
  try {
    return (await snapssGet(`/leads/${encodeURIComponent(snapssId)}`, { apiKey: closer && closer.apiKey })) || null;
  } catch (e) {
    console.warn(`[tunnel] GET /leads/:id KO pour lead ${snapssId} (note+frustrations indispo, envoi NON bloqué): ${e.message}`);
    return null;
  }
}

/** Dernière VRAIE note à partir d'un detail déjà chargé (exclut les lignes "Statut …"). */
function derniereNoteFrom(detail) {
  const notes = detail && Array.isArray(detail.notes) ? detail.notes : [];
  const real = notes
    .filter((n) => n && typeof n.action === 'string' && n.action.trim() && !n.action.trim().startsWith('Statut'))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return real.length ? real[0].action.trim() : null;
}

/** (compat / tests) Dernière VRAIE note via GET /leads/:id. */
async function getDerniereNote(snapssId, closer) {
  return derniereNoteFrom(await fetchLeadDetail(snapssId, closer));
}

// --------------------------------------------------------------- affichage

function boutons(leadId) {
  return [
    { id: `tunnel_repondu_${leadId}`, title: '✅ Répondu' },
    { id: `tunnel_nrp_${leadId}`, title: '📵 NRP' },
    { id: `tunnel_autre_${leadId}`, title: '⋯ Autre' },
  ];
}

/** Sous-menu ouvert par « Autre… » : 3 boutons pour le MÊME lead (leadId porté dans l'id, exactement
 * comme le menu principal — le lien lead↔bouton passe par le contexte WhatsApp, pas d'état serveur).
 * « Lien » a remplacé « Retour » (2026-07-27) : envoi rapide d'un lien Snapss au prospect en ligne. */
function sousMenuBoutons(leadId) {
  return [
    { id: `tunnel_passer_${leadId}`, title: '⏭️ Passer' },
    { id: `tunnel_perdu_${leadId}`, title: '❌ Perdu' },
    { id: `tunnel_lien_${leadId}`, title: '🔗 Lien' },
  ];
}

/** Boutons d'un client GAGNE (F2a) : suivi rapide, sans jamais toucher au statut pipeline. */
function boutonsSuivi(leadId) {
  return [
    { id: `tunnel_suivifait_${leadId}`, title: '✅ Suivi fait' },
    { id: `tunnel_passer_${leadId}`, title: '⏭️ Passer' },
  ];
}

/** Affiche le lead courant (ids[0]) + 3 boutons. Saute les leads disparus. `closer` = pour la note (clé). */
async function showCurrentLead(from, session, closer) {
  const t = session.tunnel;
  if (!t || !t.ids.length) return endSprint(from, session);

  const leadId = t.ids[0];
  let p;
  try { p = await loadProspect(leadId); }
  catch (e) { // erreur base TRANSITOIRE → on ne jette PAS le lead, on garde le sprint
    console.error('[tunnel] loadProspect KO:', e.message);
    await sendTextMessage(from, "⚠️ Souci de lecture de la base. Retape « go » si ça bloque.").catch(() => {});
    return;
  }
  if (!p) { // lead RÉELLEMENT disparu du miroir → on l'enlève sans le compter et on continue
    t.ids.shift();
    await saveSession(from, session);
    return showCurrentLead(from, session, closer);
  }

  // UN SEUL GET /leads/:id : sert la dernière note ET (hors client gagné) les frustrations (piggyback).
  const detail = await fetchLeadDetail(p.snapss_id, closer);
  const note = derniereNoteFrom(detail);

  // Compteur = nombre de leads DISTINCTS déjà présentés (avance à chaque lead, passer compris).
  // Un lead passé, rejoué après toute la file active, s'affiche « reprise » (pas un nouveau numéro).
  if (!Array.isArray(t.premieresVues)) t.premieresVues = [];
  const reprise = t.premieresVues.includes(leadId);
  if (!reprise) { t.premieresVues.push(leadId); await saveSession(from, session); }
  const pos = reprise ? '🔁 reprise' : `${t.premieresVues.length}/${t.n}`;

  // F2a — client GAGNE : carte « suivi client » (rotation tous les 3 j). JAMAIS le flux pipeline
  // Répondu/NRP, qui rétrograderait un client gagné. Un seul geste utile : « Suivi fait » (réarme la
  // rotation), ou Passer. Pas de bloc frustrations (hors sujet pour un client déjà signé).
  if (p.statut === 'GAGNE') {
    const contactG = (p.nom_contact && p.nom_contact !== p.nom_entreprise) ? p.nom_contact : '';
    const telG = fmtTelephone(p.telephone); // E.164 (+33…) → cliquable dans WhatsApp
    const lignesG = [
      `🤝 ${pos} · ${prospectLabel(p)} (client)`,
      telG ? `📱 ${telG}` : '📱 (pas de numéro)',
      contactG ? `👤 ${contactG}` : null,
      `🗒️ ${note || '—'}`,
    ].filter(Boolean);
    await sendQuickReplyButtons(from, lignesG.join('\n'), boutonsSuivi(leadId)).catch(() => {});
    return;
  }

  // Frustrations client — donnée ESSENTIELLE (remplie pour ~90 % des leads : mesuré sur 65 leads réels,
  // 0 échec de fetch). Repli sur la valeur persistée en base si le fetch a échoué (envoi jamais bloqué).
  let frus;
  if (detail === null) {
    frus = frustrationCodes(p.frustrations); // fetch KO déjà loggé → repli base, on ne bloque pas l'envoi
  } else {
    frus = frustrationCodes(detail.lead && detail.lead.frustrations);
    if (!frus.length) {
      // Vide côté API alors que la quasi-totalité des leads en ont → trace pour repérer un souci sync/API
      // (et NON un affichage silencieux de rien).
      console.warn(`[tunnel] frustrations vides pour lead ${p.snapss_id} — vérifier sync/API`);
    } else if (JSON.stringify(frus) !== JSON.stringify(Array.isArray(p.frustrations) ? p.frustrations : [])) {
      // best-effort : peuple prospects.frustrations (jsonb, VRAIE liste de chaînes) — sans bloquer l'envoi.
      supabase.from('prospects').update({ frustrations: frus }).eq('id', p.id)
        .then(({ error }) => { if (error) console.warn('[tunnel] persist frustrations KO:', error.message); }, () => {});
    }
  }
  const contact = (p.nom_contact && p.nom_contact !== p.nom_entreprise) ? p.nom_contact : '';
  const tel = fmtTelephone(p.telephone); // E.164 (+33…) → cliquable dans WhatsApp
  // Métier affiché : le metier API, enrichi de la détection par nom pour les autre/null —
  // "autre (garage)", "autre (boulangerie)". Affichage seulement, aucune fenêtre déduite.
  const met = metierAffiche(p);
  const lignes = [
    `📞 ${pos} — ${prospectLabel(p)}`,
    tel ? `📱 ${tel}` : '📱 (pas de numéro)',
    `${p.statut || '?'}${met ? ` · ${met}` : ''}${contact ? ` · ${contact}` : ''}`,
  ];
  // Heure du RDV (F1a) : si le lead est en RDV_PRIS avec un rdv_datetime exploitable, on l'affiche.
  // AVEC le jour quand ce n'est pas aujourd'hui (« RDV demain 10h23 », « RDV du 17/07 13h (en
  // retard) ») : une heure seule se lisait comme « aujourd'hui » même pour un RDV d'un autre jour.
  if (p.statut === 'RDV_PRIS') {
    // RDV raté (jour antérieur, ressorti par le trieur à sa fenêtre horaire) : on le signale clairement
    // avec l'heure d'origine, pour qu'Arthur sache tout de suite pourquoi ce lead remonte.
    const rate = fmtRdvRateJour(p.rdv_datetime);
    const h = fmtRdvJourHeure(p.rdv_datetime);
    if (rate) lignes.push(`⏰ RDV raté (était prévu ${rate})`);
    else if (h) lignes.push(`🕐 RDV ${h}`);
    else if (/^\d{4}-\d{2}-\d{2}$/.test(String(p.date_relance || ''))) {
      // RDV "jour seul" (règle 0a) : jour convenu sans heure — jamais de fausse heure affichée.
      const jour = String(p.date_relance);
      const auj = parisDayStr(new Date());
      const lbl = jour === auj ? "aujourd'hui" : `le ${jour.slice(8, 10)}/${jour.slice(5, 7)}`;
      lignes.push(`🕐 RDV ${lbl} (heure à caler)`);
    }
  }
  // Segment (source : sync Snapss → prospects.segment). "Gratuit + carte" = CB déjà ajoutée =
  // haute intention (même convention que briefing/assistant). Omis si absent (~5 % des leads).
  if (p.segment) {
    lignes.push(p.segment === 'Gratuit + carte' ? '🏷️ Gratuit + carte · 💳 CB ajoutée' : `🏷️ ${p.segment}`);
  }
  // Frustrations client, en liste à puces sous le segment (format court, 0-2 lignes max).
  if (frus.length) {
    lignes.push('😤 Frustrations');
    for (const label of frustrationLabels(frus)) lignes.push(` • ${label}`);
  }
  lignes.push(`🗒️ ${note || '—'}`);
  await sendQuickReplyButtons(from, lignes.join('\n'), boutons(leadId)).catch(() => {});
}

// ------------------------------------------------------------- progression

/** Avance après une action. Marque le lead en mémoire de session (traité/passé). `closer` relayé à l'affichage. */
async function avancer(from, session, outcome, closer) {
  const t = session.tunnel;
  if (!t || !t.ids.length) return;
  const leadId = t.ids[0];
  if (!Array.isArray(session.tunnel_traites)) session.tunnel_traites = [];
  if (!Array.isArray(session.tunnel_passes)) session.tunnel_passes = [];
  t.counts[outcome] = (t.counts[outcome] || 0) + 1;

  if (!Array.isArray(t.reportes)) t.reportes = [];
  if (outcome === 'passer') {
    if (!session.tunnel_passes.includes(leadId)) session.tunnel_passes.push(leadId); // passé cette session
    t.reportes.push(t.ids.shift()); // sort de la file active → rejoué APRÈS toute la file active
    t.passStreak = (t.passStreak || 0) + 1;
  } else {
    // répondu/nrp : terminal → traité (et retiré des "passés" s'il y était)
    session.tunnel_passes = session.tunnel_passes.filter((id) => id !== leadId);
    if (!session.tunnel_traites.includes(leadId)) session.tunnel_traites.push(leadId);
    t.ids.shift();
    t.passStreak = 0; // un traitement casse la série de "passer"
  }

  // File active épuisée mais des reportés en attente → nouveau tour sur les reportés (les "reprise").
  // Anti-boucle : si on vient de passer TOUS les reportés d'affilée (aucun traité), on arrête net.
  if (t.ids.length === 0 && t.reportes.length) {
    if (t.passStreak >= t.reportes.length) return endSprint(from, session);
    t.ids = t.reportes;
    t.reportes = [];
    t.passStreak = 0;
  }

  // Fin de sprint : N leads TERMINÉS (répondu+nrp), OU plus rien à montrer.
  if (doneCount(t) >= t.n || t.ids.length === 0) return endSprint(from, session);
  await saveSession(from, session);
  return showCurrentLead(from, session, closer);
}

async function endSprint(from, session) {
  const c = (session.tunnel && session.tunnel.counts) || { repondu: 0, nrp: 0, perdu: 0, suivi: 0, passer: 0 };
  const labelFiltre = session.tunnel && session.tunnel.filtreLabel ? ` ${session.tunnel.filtreLabel}` : '';
  delete session.tunnel;
  delete session.tunnel_lead_id;
  delete session.tunnel_recap;
  session.state = 'idle';
  await saveSession(from, session);
  const suiviTxt = c.suivi ? `, ${c.suivi} suivis` : '';
  await sendTextMessage(from, `🏁 Sprint${labelFiltre} fini. ${c.repondu || 0} répondus, ${c.nrp || 0} NRP, ${c.perdu || 0} perdus${suiviTxt}, ${c.passer || 0} passés.\nRelance quand tu veux : « go [N] » ou « go [N] resto / nrp1 / cb… ».`).catch(() => {});
}

// ----------------------------------------------------------- lancement sprint

async function startSprint(from, session, n, filtreKey = null, force = false) {
  const closer = await requireCloser(from); // numéro inconnu → message + stop (aucun lead)
  if (!closer) return;
  const filtre = filtreKey ? filtreParKey(filtreKey) : null;
  trieur.startSync(closer); // idempotent : lance le timer 20 min DU closer s'il ne tourne pas
  if (trieur.cacheInfo(closer).at === 0) await trieur.refreshCache(closer); // premier "go" : amorcer SON cache
  const info = trieur.cacheInfo(closer);
  const now = new Date();
  // Sprint filtré FORCÉ (option B validée) : les fenêtres métier sautent, sur décision explicite.
  const file = filtrerFile(trieur.getFileAppels(closer, now, force ? { ignorerFenetre: true } : {}), filtre);
  // Mémoire de session (persiste entre les "go", reset via "reset") : on ne re-propose jamais
  // un lead déjà traité (Répondu/NRP) ou passé cette session.
  if (!Array.isArray(session.tunnel_traites)) session.tunnel_traites = [];
  if (!Array.isArray(session.tunnel_passes)) session.tunnel_passes = [];
  const vus = new Set([...session.tunnel_traites, ...session.tunnel_passes]);
  const dispo = file.filter((l) => !vus.has(l.id));
  const size = Math.min(n, MAX_SPRINT, dispo.length);
  const labelFiltre = filtre ? ` ${filtre.label}` : '';
  if (size === 0) {
    // Sprint filtré vide UNIQUEMENT à cause des fenêtres métier → option B : avertir + forcer.
    if (filtre && !force) {
      const horsFenetre = filtrerFile(trieur.getFileAppels(closer, now, { ignorerFenetre: true }), filtre)
        .filter((l) => !vus.has(l.id));
      if (horsFenetre.length) {
        session.state = 'attente_forcer_sprint';
        session.tunnel_force_pending = { n, filtreKey: filtre.key, at: Date.now() };
        await saveSession(from, session);
        const fen = fenetresLabel(filtre);
        await sendTextMessage(from, `⏰ ${horsFenetre.length} lead${horsFenetre.length > 1 ? 's' : ''}${labelFiltre} dispo, mais hors créneau${fen ? ` (fenêtre : ${fen})` : ''}. La fenêtre convertit mieux, mais c'est toi qui décides : réponds « forcer » pour lancer quand même, ou « non ».`).catch(() => {});
        return;
      }
    }
    const msg = file.length === 0
      ? `Aucun lead${labelFiltre} appelable dans la file pour l'instant.`
      : `Tous les leads${labelFiltre} dispo ont déjà été traités ou passés cette session. Tape « reset » pour repartir de zéro.`;
    await sendTextMessage(from, msg).catch(() => {});
    return;
  }
  session.tunnel = {
    ids: dispo.slice(0, size).map((l) => l.id),
    n: size,
    filtre: filtre ? filtre.key : null,        // relancé tel quel à la reprise, affiché en fin
    filtreLabel: filtre ? filtre.label : null,
    force: !!force,
    counts: { repondu: 0, nrp: 0, passer: 0 },
    passStreak: 0,
    reportes: [],       // leads passés, rejoués après toute la file active (les "reprise")
    premieresVues: [],  // leads déjà présentés (pour le compteur qui avance à chaque lead)
    started_at: Date.now(),
  };
  session.state = 'idle';
  delete session.tunnel_lead_id;
  delete session.tunnel_recap;
  delete session.tunnel_force_pending;
  await saveSession(from, session);
  // Fail-closed : non scopé = synchro KO → file vide (jamais de leads hors périmètre).
  const warn = info.scoped ? '' : '⚠️ Synchro CRM incomplète pour toi — relance dans 1 min si la file est vide.\n';
  const forceTxt = force ? ' (hors créneau, forcé)' : '';
  await sendTextMessage(from, `${warn}🚀 Sprint${labelFiltre} de ${size} lead${size > 1 ? 's' : ''}${forceTxt}. C'est parti.`).catch(() => {});
  return showCurrentLead(from, session, closer);
}

// -------------------------------------------------------------- texte (go)

// Verrou anti-réentrance des TEXTES tunnel (même besoin que _tunnelBtnInFlight) : deux textes
// en rafale ("c'est bon" + "ok") passeraient tous deux le check d'état → double avancée.
const _tunnelTextInFlight = new Set();

/**
 * Gère les textes du tunnel : "go [N]", la demande de nombre, la reprise, le oui/non du recap
 * et la boucle de retouche. Verrouillé par `from`. @returns {Promise<boolean>} true si consommé.
 */
async function handleTunnelText(from, text) {
  if (_tunnelTextInFlight.has(from)) {
    await sendTextMessage(from, '⏳ Je traite encore ton message précédent — renvoie celui-ci dans un instant.').catch(() => {});
    return true;
  }
  _tunnelTextInFlight.add(from);
  try { return await handleTunnelTextInner(from, text); }
  finally { _tunnelTextInFlight.delete(from); }
}

async function handleTunnelTextInner(from, text) {
  const session = await getSession(from);
  const t = (text || '').trim();

  // 0. Reset : efface la mémoire de session (leads traités/passés) → repart de zéro au prochain "go".
  if (/^(reset|go\s+reset|remise\s+[àa]\s+z[ée]ro)\s*[!.?]*$/i.test(t)) {
    delete session.tunnel;
    delete session.tunnel_traites;
    delete session.tunnel_passes;
    delete session.tunnel_lead_id;
    delete session.tunnel_recap;
    session.state = 'idle';
    await saveSession(from, session);
    await sendTextMessage(from, '🔄 Tunnel réinitialisé (mémoire des leads traités/passés effacée). Tape « go [N] ».').catch(() => {});
    return true;
  }

  // 0bis. Stop : arrêt PROPRE du sprint en cours (symétrique de « go »). Liste BLANCHE d'états :
  // uniquement les états possédés par le tunnel où « stop » n'a pas déjà un sens local. Ailleurs
  // (attente de vocal → branche 3bis, sprint forcé → branche 1bis, confirmation de CR, flux
  // rédaction), le comportement existant de « stop » garde la main.
  const STOP_STATES = [undefined, null, '', 'idle', 'attente_reprise_tunnel', 'attente_nombre_leads', 'tunnel_attente_recap', 'tunnel_retouche_recap'];
  if (STOP_RE.test(t) && STOP_STATES.includes(session.state)) {
    if (session.tunnel && Array.isArray(session.tunnel.ids)) {
      const tun = session.tunnel;
      const traites = doneCount(tun);
      const passes = (tun.counts && tun.counts.passer) || 0;
      const restants = tun.ids.length + (Array.isArray(tun.reportes) ? tun.reportes.length : 0);
      const labelFiltre = tun.filtreLabel ? ` ${tun.filtreLabel}` : '';
      delete session.tunnel;
      delete session.tunnel_lead_id;
      delete session.tunnel_recap;
      delete session.tunnel_reprise_n;
      delete session.tunnel_filtre_pending;
      delete session.tunnel_force_pending;
      // États temporaires de la session vidés (comme « reset »). La garde « appelé aujourd'hui »
      // (dernier_appel_at en base) N'EST PAS touchée : un lead traité aujourd'hui ne redevient
      // pas appelable au prochain « go » du jour. Seuls les « passés » redeviennent proposables.
      delete session.tunnel_traites;
      delete session.tunnel_passes;
      session.state = 'idle';
      await saveSession(from, session);
      await sendTextMessage(from, `🛑 Sprint${labelFiltre} arrêté. ${traites} traité${traites > 1 ? 's' : ''}, ${passes} passé${passes > 1 ? 's' : ''}, ${restants} restant${restants > 1 ? 's' : ''} non traité${restants > 1 ? 's' : ''}.\nRelance quand tu veux : « go [N] [filtre] ».`).catch(() => {});
      return true;
    }
    // Pas de sprint actif mais une question de lancement en attente (« combien de leads ? ») →
    // « stop » l'annule proprement.
    if (session.state === 'attente_nombre_leads') {
      session.state = 'idle';
      delete session.tunnel_filtre_pending;
      await saveSession(from, session);
      await sendTextMessage(from, 'OK, sprint annulé. « go [N] » quand tu veux.').catch(() => {});
      return true;
    }
    // Sinon on ne répond que si le message vise EXPLICITEMENT le sprint — un « stop » nu hors
    // sprint reste disponible pour les autres flux (routage normal).
    if (/sprint/i.test(t)) {
      await sendTextMessage(from, 'Pas de sprint en cours. « go [N] » pour en lancer un.').catch(() => {});
      return true;
    }
  }

  // Closer courant (clé + signature) pour les branches reprise/recap/retouche ci-dessous.
  // Résolution DOUCE (null toléré : startSprint refait la garde stricte au « go »).
  const { closer } = await resolveCloser(from);

  // 1. Attente du nombre de leads (après "go" sans nombre — un filtre éventuel est en attente).
  // La réponse peut contenir elle-même un filtre (« go 25 coiffeur ») : il PRIME sur le pending,
  // et une typo de filtre est signalée au lieu d'être avalée en silence.
  if (session.state === 'attente_nombre_leads') {
    const pg = parseGo(t);
    if (pg && pg.motInconnu) {
      await sendTextMessage(from, `Je ne connais pas le filtre « ${pg.motInconnu} ». Dispo : resto, coiffeur, institut, retail, garage, nrp1/nrp2/nrp3, nrp, nouveau, appeler, acloser, noshow, gagne, cb.`).catch(() => {});
      return true;
    }
    const m = t.match(/(\d{1,3})/); // accepte « 25 » ET « go 25 » (les deux formats suggérés par le prompt)
    if (!m) { await sendTextMessage(from, 'Combien de leads ? (ex : « go 25 » ou juste « 25 »)').catch(() => {}); return true; }
    session.state = 'idle';
    const filtrePending = (pg && pg.filtre && pg.filtre.key) || session.tunnel_filtre_pending || null;
    delete session.tunnel_filtre_pending;
    await startSprint(from, session, parseInt(m[1], 10), filtrePending);
    return true;
  }

  // 1bis. Attente de confirmation « forcer » (sprint filtré hors fenêtre métier — option B).
  if (session.state === 'attente_forcer_sprint' && session.tunnel_force_pending) {
    const pend = session.tunnel_force_pending;
    // TTL 10 min : un « oui » des heures plus tard ne doit pas lancer un sprint forcé surprise.
    if (!pend.at || Date.now() - pend.at > 10 * 60 * 1000) {
      session.state = 'idle';
      delete session.tunnel_force_pending;
      await saveSession(from, session);
      // état périmé → le texte suit le routing normal (un « go … » relance le flux propre)
    } else if (parseGo(t)) {
      // « go … » ici = NOUVELLE intention de sprint, pas une réponse au « forcer ? » : on
      // abandonne la proposition et on laisse la branche 4 traiter la commande normalement.
      session.state = 'idle';
      delete session.tunnel_force_pending;
      await saveSession(from, session);
    } else if (/^(forcer?|oui|ok|vas.?y)\s*[!.]*$/i.test(t)) {
      session.state = 'idle';
      delete session.tunnel_force_pending;
      await startSprint(from, session, pend.n, pend.filtreKey, true); // fenêtres levées, décision explicite
      return true;
    } else if (/^(non|nan|no|annule[rz]?|laisse|stop)\s*[!.]*$/i.test(t)) {
      session.state = 'idle';
      delete session.tunnel_force_pending;
      await saveSession(from, session);
      await sendTextMessage(from, 'OK, on attend le créneau. Relance « go » quand tu veux.').catch(() => {});
      return true;
    } else {
      await sendTextMessage(from, 'Réponds « forcer » pour lancer hors créneau, ou « non » pour attendre.').catch(() => {});
      return true;
    }
  }

  // 2. Reprise / redémarrage (après "go" avec un sprint déjà en cours)
  if (session.state === 'attente_reprise_tunnel') {
    if (/^(reprendre|reprends|continue|continuer)\b/i.test(t)) {
      session.state = 'idle';
      await saveSession(from, session);
      await sendTextMessage(from, '↩️ On reprend.').catch(() => {});
      await showCurrentLead(from, session, closer);
      return true;
    }
    const pg = parseGo(t);
    if (pg && pg.motInconnu) { // typo de filtre → signalée, JAMAIS un redémarrage non filtré silencieux
      await sendTextMessage(from, `Je ne connais pas le filtre « ${pg.motInconnu} ». Dispo : resto, coiffeur, institut, retail, garage, nrp1/nrp2/nrp3, nrp, nouveau, appeler, acloser, noshow, gagne, cb.`).catch(() => {});
      return true;
    }
    if (/^(recommencer|recommence|nouveau|reset)\b/i.test(t) || (pg && (pg.n || pg.filtre))) {
      session.state = 'idle';
      delete session.tunnel;
      await startSprint(from, session, (pg && pg.n) || session.tunnel_reprise_n || 10, pg && pg.filtre ? pg.filtre.key : null);
      return true;
    }
    await sendTextMessage(from, 'Réponds « reprendre » pour continuer, ou « go N » pour repartir de zéro.').catch(() => {});
    return true;
  }

  // 3. Recap oui/non (après un "Répondu" finalisé)
  if (session.state === 'tunnel_attente_recap' && session.tunnel_recap) {
    const rec = session.tunnel_recap;
    if (YES_RE.test(t)) {
      // Arme la boucle AVANT la génération (un 2e « oui » pendant la rédaction ne régénère pas,
      // et aucun saveSession périmé ne vient écraser un reset concurrent après coup).
      session.state = 'tunnel_retouche_recap';
      session.tunnel_recap = { ...rec, retouches: [] };
      await saveSession(from, session);
      await sendTextMessage(from, '✍️ Je rédige le recap…').catch(() => {});
      // KO → message géré par envoyerRecap ; on RESTE dans la boucle (état déjà tunnel_retouche_recap) :
      // l'utilisateur réessaie en redisant sa demande, ou « c'est bon »/bouton pour avancer. Jamais bloqué.
      await genRecapLocked(from, rec.leadId, [], closer);
      return true;
    }
    if (NO_RE.test(t)) {
      session.state = 'idle';
      delete session.tunnel_recap;
      delete session.pending_retouche;
      delete session.pending_redaction;
      await saveSession(from, session);
      await finishRepondu(from, closer);
      return true;
    }
    await sendTextMessage(from, 'Recap ? clique « ✅ Oui, un recap » / « ⏭️ Non, suivant », ou réponds « oui » / « non ».').catch(() => {});
    return true;
  }

  // 3ter. Boucle de modification du recap : tout texte = instruction de retouche, sortie sur validation.
  if (session.state === 'tunnel_retouche_recap' && session.tunnel_recap) {
    await appliquerRetoucheRecap(from, session, t, closer);
    return true;
  }

  // 3bis. Attente du vocal post-"Répondu" : un TEXTE ici ne doit PAS fuir vers le legacy immo gelé.
  if (session.state === 'attente_vocal_repondu') {
    if (/^(annule|annuler|laisse|stop|passe|passer)\b/i.test(t)) {
      session.state = 'idle';
      delete session.tunnel_lead_id;
      await saveSession(from, session);
      if (session.tunnel) { await showCurrentLead(from, session, closer); return true; }
      await sendTextMessage(from, 'OK, annulé.').catch(() => {});
      return true;
    }
    await sendTextMessage(from, "🎙️ J'attends ton vocal (ou clique 📵 NRP / ⏭️ Passer sur le lead).").catch(() => {});
    return true;
  }

  // 4. Déclencheur "go [N] [filtre]" — SEULEMENT en session idle : ne hijacke pas une
  // confirmation/rédaction en cours. Filtres : resto, coiffeur, institut, retail, garage,
  // nrp1/2/3, nrp, nouveau, appeler, acloser, noshow, gagne, cb (UN seul à la fois).
  const g = parseGo(t);
  if (g && (!session.state || session.state === 'idle')) {
    if (g.motInconnu) {
      await sendTextMessage(from, `Je ne connais pas le filtre « ${g.motInconnu} ». Dispo : resto, coiffeur, institut, retail, garage, nrp1/nrp2/nrp3, nrp, nouveau, appeler, acloser, noshow, gagne, cb. Ex : « go 15 resto ».`).catch(() => {});
      return true;
    }
    if (session.tunnel && session.tunnel.ids && session.tunnel.ids.length) {
      session.state = 'attente_reprise_tunnel';
      session.tunnel_reprise_n = g.n || null;
      await saveSession(from, session);
      const reste = session.tunnel.n - doneCount(session.tunnel);
      const enCours = session.tunnel.filtreLabel ? ` (sprint ${session.tunnel.filtreLabel})` : '';
      await sendTextMessage(from, `Un sprint est déjà en cours${enCours} (${reste} lead${reste > 1 ? 's' : ''} restants). « reprendre » pour continuer, ou « go N [filtre] » pour repartir de zéro.`).catch(() => {});
      return true;
    }
    if (g.n) { await startSprint(from, session, g.n, g.filtre ? g.filtre.key : null); return true; }
    session.state = 'attente_nombre_leads';
    session.tunnel_filtre_pending = g.filtre ? g.filtre.key : null;
    await saveSession(from, session);
    await sendTextMessage(from, `Combien de leads${g.filtre ? ` ${g.filtre.label}` : ''} ? (ex : « go 25${g.filtre ? ` ${t.trim().split(/\s+/).pop()}` : ''} »)`).catch(() => {});
    return true;
  }

  return false;
}

// recharge la session (elle contient encore le tunnel avec ids[0] = lead répondu) puis avance.
async function finishRepondu(from, closer) { const s = await getSession(from); await avancer(from, s, 'repondu', closer); }

/**
 * Génère + envoie le brouillon recap (draft + lien wa.me). Jamais d'envoi auto au prospect.
 * @param {string[]} [retouches] - instructions de modification accumulées (boucle de retouche)
 * @param {object} [closer] - closer courant : SA clé signe le recap (getCloserName sous sa clé)
 * @returns {Promise<boolean>} true si un brouillon a bien été envoyé
 */
async function envoyerRecap(from, leadId, retouches = [], closer) {
  try {
    const p = await loadProspect(leadId);
    if (!p) return false;
    const { buildDraftReply } = require('./redaction-command');
    const draft = await buildDraftReply('recap', p, { retouches, apiKey: closer && closer.apiKey });
    if (!draft || !draft.ok) { // KO : message UNIQUE et cohérent — on reste dans la boucle, jamais bloqué
      await sendTextMessage(from, '⚠️ La rédaction du recap a échoué. Redis ta demande pour réessayer, ou « c\'est bon » pour passer au lead suivant.').catch(() => {});
      return false;
    }
    const replyOk = draft.reply ? await sendTextMessage(from, draft.reply).then(() => true, () => false) : false;
    if (draft.linkMessage) await sendTextMessage(from, draft.linkMessage).catch(() => {});
    // Passe de réécriture (retouche.js) : le DERNIER texte généré est la base des retouches
    // suivantes. Persisté APRÈS un envoi réussi (le draft en session = ce que le closer a VU),
    // sur session rechargée (la génération a duré, l'état a pu bouger).
    if (draft.draft && replyOk) {
      const fresh = await getSession(from);
      if (fresh.tunnel_recap && fresh.tunnel_recap.leadId === leadId) {
        fresh.tunnel_recap = { ...fresh.tunnel_recap, draft: draft.draft };
        await saveSession(from, fresh);
      }
    }
    // Sortie CLAIRE sous le brouillon : un clic avance au lead suivant. La retouche (texte
    // ou vocal) reste possible en parallèle — la boucle ne doit jamais empêcher d'avancer.
    await sendQuickReplyButtons(from, '👉 Valide pour passer au lead suivant, ou dicte/écris une modif.', [
      { id: `tunnel_recapok_${leadId}`, title: '✅ Valider et suivant' },
    ]).catch(() => {});
    return true;
  } catch (e) {
    console.error('[tunnel] recap KO:', e.message);
    await sendTextMessage(from, '⚠️ Recap impossible (voir logs). Redis ta demande, ou « c\'est bon » pour le suivant.').catch(() => {});
    return false;
  }
}

// Sortie de la boucle de retouche : VALIDATION (fin de virgule/« merci »/ponctuation tolérés) vs ABANDON.
const RECAP_VALIDE_RE = /^\s*(oui|c'?est bon|ok(?:ay)?|valid[ée]?|parfait|nickel|impec(?:cable)?|ça marche|ca marche|bon|top)\s*(,?\s*merci)?\s*[!.,…👍]*\s*$/i;
const RECAP_ABANDON_RE = /^\s*(non|stop|annule[rz]?|laisse( tomber)?)\s*[!.,…]*\s*$/i;

// Verrou : une seule génération de recap à la fois par numéro (évite le double-« oui » pendant
// la rédaction Groq et les brouillons livrés dans le désordre).
const _recapGenInFlight = new Set();
async function genRecapLocked(from, leadId, retouches, closer) {
  if (_recapGenInFlight.has(from)) return true; // déjà en cours (le message d'attente est géré par l'appelant)
  _recapGenInFlight.add(from);
  try { return await envoyerRecap(from, leadId, retouches, closer); }
  finally { _recapGenInFlight.delete(from); }
}

/**
 * Cœur de la boucle de modification du recap (texte OU vocal transcrit).
 * Validation/abandon → avance au lead suivant. Sinon → l'instruction s'empile et le brouillon est régénéré.
 */
async function appliquerRetoucheRecap(from, session, texte, closer) {
  const rec = session.tunnel_recap;
  const t = (texte || '').trim();
  if (!t) { await sendTextMessage(from, 'Dis-moi la modif (« plus court », « tutoie », « ajoute … ») ou « c\'est bon ».').catch(() => {}); return; }

  // « go [N] [filtre] » ici = envie d'enchaîner, pas une retouche : on guide au lieu d'empiler
  // une consigne absurde (parseGo couvre aussi les formes filtrées, GO_RE ne les voyait pas).
  if (parseGo(t)) {
    await sendTextMessage(from, 'Finis d\'abord le recap : « c\'est bon » pour valider, puis relance « go ».').catch(() => {});
    return;
  }
  // Une génération est déjà en cours (2e « oui », retouche pendant la rédaction) : ne rien empiler
  // sur un état qui bouge — on prévient au lieu de perdre/écraser.
  if (_recapGenInFlight.has(from)) {
    await sendTextMessage(from, '⏳ Recap en cours de rédaction — renvoie ta modif juste après le brouillon.').catch(() => {});
    return;
  }

  const abandon = RECAP_ABANDON_RE.test(t);
  if (abandon || RECAP_VALIDE_RE.test(t)) { // sortie de boucle → avance au lead suivant
    session.state = 'idle';
    delete session.tunnel_recap;
    // Filet : purge tout résidu d'état de la rédaction à la demande (attente_retouche_redaction)
    // pour qu'aucune "attente de retouche" fantôme ne bloque le lead suivant.
    delete session.pending_retouche;
    delete session.pending_redaction;
    await saveSession(from, session);
    await sendTextMessage(from, abandon
      ? 'OK, on garde le dernier brouillon tel quel.'
      : '✅ Recap validé (rien ne part automatiquement — utilise le lien wa.me).').catch(() => {});
    if (session.tunnel) await finishRepondu(from, closer);
    return;
  }

  const retouches = [...(rec.retouches || []), t];
  session.tunnel_recap = { ...rec, retouches };
  await saveSession(from, session); // persiste AVANT la réécriture (si Groq est lent/KO, l'instruction n'est pas perdue)
  await sendTextMessage(from, '✍️ Je retouche…').catch(() => {});

  // PASSE DE RÉÉCRITURE (retouche.js) : l'instruction s'applique sur le DERNIER texte généré,
  // jamais de retour à la template (dont les exemples écrasaient les retouches de style).
  // Pas de dernier texte (génération initiale KO) → repli sur l'ancienne régénération template.
  if (rec.draft) {
    await appliquerReecriture(from, rec, t, closer);
    return;
  }
  await genRecapLocked(from, rec.leadId, retouches, closer); // KO → message géré par envoyerRecap (on reste dans la boucle)
}

/**
 * Réécriture du dernier brouillon du tunnel + envoi (texte, lien wa.me reconstruit, bouton valider).
 * Échec (70b indispo, prix hors catalogue) → le brouillon précédent reste valable, on reste en boucle.
 */
async function appliquerReecriture(from, rec, instruction, closer) {
  if (_recapGenInFlight.has(from)) return; // même verrou que la génération
  _recapGenInFlight.add(from);
  try {
    const { reecrireBrouillon, messageEchec } = require('./retouche');
    const { getCloserName } = require('./client');
    let nom = closer && closer.nom;
    try { nom = await getCloserName(closer && closer.apiKey); } catch { /* repli closers.nom */ }
    const r = await reecrireBrouillon(rec.draft, instruction, nom);
    if (!r.ok) { await sendTextMessage(from, messageEchec(r.raison)).catch(() => {}); return; }
    // Envoi d'abord, persistance ensuite : le draft en session ne doit JAMAIS diverger du dernier
    // texte que le closer a VU (un envoi Meta KO ne doit pas déplacer la base des retouches).
    const envoye = await sendTextMessage(from, r.texte).then(() => true, () => false);
    if (!envoye) { console.warn('[tunnel] envoi retouche KO — draft non persisté'); return; }
    const fresh = await getSession(from);
    if (!fresh.tunnel_recap || fresh.tunnel_recap.leadId !== rec.leadId) {
      await sendTextMessage(from, 'La boucle recap est terminée entre-temps, retouche non appliquée.').catch(() => {});
      return;
    }
    fresh.tunnel_recap = { ...fresh.tunnel_recap, draft: r.texte };
    await saveSession(from, fresh);
    // Lien wa.me reconstruit avec le texte RETOUCHÉ (l'ancien lien portait l'ancien texte).
    try {
      const { waLink } = require('./redaction-command');
      const p = await loadProspect(rec.leadId);
      const lien = p && waLink(p.telephone, r.texte);
      if (lien) {
        const prenom = p.nom_contact ? String(p.nom_contact).split(/\s+/)[0] : 'le prospect';
        await sendTextMessage(from, `🔗 Lien direct pour envoyer à ${prenom} :\n${lien}`).catch(() => {});
      }
    } catch (e) { console.warn('[tunnel] lien wa.me retouche KO:', e.message); }
    await sendQuickReplyButtons(from, '👉 Valide pour passer au lead suivant, ou dicte/écris une autre modif.', [
      { id: `tunnel_recapok_${rec.leadId}`, title: '✅ Valider et suivant' },
    ]).catch(() => {});
  } finally {
    _recapGenInFlight.delete(from);
  }
}

/**
 * Retouche dictée en VOCAL pendant tunnel_retouche_recap. Appelé par handleCallAudio EN AMONT
 * du matching (même mécanique que attente_vocal_repondu). @returns {Promise<boolean>} true.
 */
async function handleRecapRetoucheVocal(msg) {
  const from = msg.from;
  let buffer;
  try { buffer = await downloadMedia(msg.audio.id); }
  catch (e) { await sendTextMessage(from, 'Échec du téléchargement, redis ta modif (ou écris-la).').catch(() => {}); return true; }
  try {
    const { transcribeAudio } = require('../calls/transcribe');
    const tr = await transcribeAudio(buffer, msg.audio?.mime_type || 'audio/ogg');
    const texte = tr && tr.transcript_raw ? tr.transcript_raw.trim() : '';
    if (!texte) { await sendTextMessage(from, "J'ai pas capté ta modif, redis ou écris-la.").catch(() => {}); return true; }
    // RECHARGE la session : la transcription a duré, un texte concurrent ("c'est bon", reset…)
    // a pu la faire évoluer — travailler sur le snapshot d'avant écraserait ses écritures.
    const fresh = await getSession(from);
    if (fresh.state !== 'tunnel_retouche_recap' || !fresh.tunnel_recap) {
      await sendTextMessage(from, 'La boucle recap est terminée entre-temps — ta dictée n\'a pas été appliquée.').catch(() => {});
      return true;
    }
    const { closer } = await resolveCloser(from); // clé pour signer le recap régénéré (null toléré)
    await appliquerRetoucheRecap(from, fresh, texte, closer);
  } catch (e) {
    console.error('[tunnel] retouche vocale KO:', e.message);
    await sendTextMessage(from, 'Transcription impossible, écris ta modif en texte.').catch(() => {});
  }
  return true;
}

/**
 * Vocal reçu pendant la question « Besoin d'un recap ? (oui / non) » : on le transcrit et on le
 * route dans la même logique que le texte (oui → recap, non → lead suivant) au lieu de le laisser
 * partir en CR générique qui écraserait l'état du tunnel. @returns {Promise<boolean>} true.
 */
async function handleRecapOuiNonVocal(msg) {
  const from = msg.from;
  let buffer;
  try { buffer = await downloadMedia(msg.audio.id); }
  catch (e) { await sendTextMessage(from, 'Échec du téléchargement — réponds « oui » ou « non » par écrit.').catch(() => {}); return true; }
  try {
    const { transcribeAudio } = require('../calls/transcribe');
    const tr = await transcribeAudio(buffer, msg.audio?.mime_type || 'audio/ogg');
    const texte = tr && tr.transcript_raw ? tr.transcript_raw.trim() : '';
    if (!texte) { await sendTextMessage(from, "J'ai pas capté. Recap ? réponds « oui » ou « non ».").catch(() => {}); return true; }
    await handleTunnelText(from, texte); // recharge la session et rejoue la branche oui/non
  } catch (e) {
    console.error('[tunnel] oui/non vocal KO:', e.message);
    await sendTextMessage(from, 'Transcription impossible — réponds « oui » ou « non » par écrit.').catch(() => {});
  }
  return true;
}

// -------------------------------------------------------------- boutons

// Verrou anti double-clic / retry webhook : un seul traitement de bouton tunnel à la fois par numéro.
// Sans ça, deux webhooks du MÊME bouton avant le saveSession du 1er passent tous deux le garde
// t.ids[0]===leadId et avancent deux fois (revue TOCTOU).
const _tunnelBtnInFlight = new Set();

/** tunnel_repondu_/nrp_/passer_/perdu_/autre_/retour_/lien_/suivifait_ + tunnel_recapoui_/recapnon_/recapok_ <leadId>. Verrouillé par `from`. */
async function handleTunnelButton(from, buttonId) {
  if (!/^tunnel_(repondu|nrp|passer|perdu|autre|retour|lien|suivifait|recap(oui|non|ok))_/.test(buttonId)) return;
  if (_tunnelBtnInFlight.has(from)) { console.warn('[tunnel] clic ignoré (déjà en cours):', from); return; }
  _tunnelBtnInFlight.add(from);
  try { return await handleTunnelButtonInner(from, buttonId); }
  finally { _tunnelBtnInFlight.delete(from); }
}

async function handleTunnelButtonInner(from, buttonId) {
  // Boutons du recap (oui / non / valider-et-suivant) → équivalents texte, routés vers la
  // logique de handleTunnelText déjà vérifiée (états, verrous, avancée, purge d'état).
  const rec = buttonId.match(/^tunnel_recap(oui|non|ok)_/);
  if (rec) {
    const equiv = { oui: 'oui', non: 'non', ok: "c'est bon" }[rec[1]];
    return handleTunnelText(from, equiv);
  }

  // « Lien » (sous-menu Autre, 2026-07-27) : envoie la liste des liens Snapss. Action SANS
  // effet sur le sprint (aucune avancée, aucune écriture, état intact — un « Répondu » armé
  // reste armé). Traitée AVANT les gardes d'état : les liens ne dépendent pas du lead, un
  // clic sur une vieille carte ou après la fin du sprint doit marcher quand même.
  if (/^tunnel_lien_/.test(buttonId)) {
    const { sendLienList } = require('./liens');
    await sendLienList(from);
    return;
  }

  const m = buttonId.match(/^tunnel_(repondu|nrp|passer|perdu|autre|retour|suivifait)_(.+)$/);
  if (!m) return;
  const action = m[1];
  const leadId = m[2];
  const session = await getSession(from);
  const t = session.tunnel;

  if (!t || !t.ids.length) { await sendTextMessage(from, 'Aucun sprint en cours. Lance « go [N] ».').catch(() => {}); return; }
  // Recap en attente (proposition ou boucle de retouche) : le lead courant est déjà traité —
  // un clic ici double-avancerait. On bloque.
  if (session.state === 'tunnel_attente_recap') {
    await sendTextMessage(from, "Réponds d'abord au recap : « oui » ou « non ».").catch(() => {});
    return;
  }
  if (session.state === 'tunnel_retouche_recap') {
    await sendTextMessage(from, 'Finis d\'abord le recap : donne ta modif ou dis « c\'est bon ».').catch(() => {});
    return;
  }

  // Closer courant : garde STRICTE ici car un clic NRP écrit RÉELLEMENT au CRM — jamais sous
  // une mauvaise clé. Numéro inconnu → message + stop (aucune écriture).
  const closer = await requireCloser(from);
  if (!closer) return;

  if (t.ids[0] !== leadId) { // bouton périmé (double-clic / ancien message) → re-affiche le lead courant
    await sendTextMessage(from, 'Bouton périmé — voici le lead courant.').catch(() => {});
    return showCurrentLead(from, session, closer);
  }

  // Un clic NRP/Passer/Perdu/Autre/Retour annule un éventuel "Répondu" armé juste avant.
  if (session.state === 'attente_vocal_repondu') { session.state = 'idle'; delete session.tunnel_lead_id; }

  const safeLoad = async () => { try { return await loadProspect(leadId); } catch (e) { console.error('[tunnel] loadProspect KO:', e.message); return null; } };

  if (action === 'autre') {
    // « Autre… » → 2e message à 3 boutons (Passer/Perdu/Retour) pour le MÊME lead. Aucune écriture,
    // aucune avancée. saveSession persiste l'éventuelle annulation du "Répondu" armé ci-dessus.
    await saveSession(from, session);
    const p = await safeLoad();
    await sendQuickReplyButtons(from, `Autre action pour ${p ? prospectLabel(p) : 'ce lead'} :`, sousMenuBoutons(leadId)).catch(() => {});
    return;
  }

  if (action === 'retour') {
    // Retour au message principal (Répondu/NRP/Autre…) sans rien changer au lead.
    await saveSession(from, session);
    return showCurrentLead(from, session, closer);
  }

  if (action === 'passer') {
    await saveSession(from, session);
    return avancer(from, session, 'passer', closer);
  }

  if (action === 'suivifait') {
    // F2a — client GAGNE suivi : on réarme la rotation 3 jours (date_dernier_suivi_gagne = aujourd'hui)
    // + dernier_appel_at (ne repas le re-montrer aujourd'hui). AUCUNE écriture de statut CRM (le client
    // reste GAGNE). Purement LOCAL (rotation gérée côté Immos, pas côté Snapss).
    const p = await safeLoad();
    const today = parisDayStr(new Date());
    const nowIso = new Date().toISOString();
    let ligne = `🤝 ${p ? prospectLabel(p) : 'Client'} : suivi noté, il revient dans 3 j.`;
    try {
      await supabase.from('prospects').update({ date_dernier_suivi_gagne: today, dernier_appel_at: nowIso, updated_at: nowIso }).eq('id', leadId);
      trieur.patchCacheLead(closer, leadId, { date_dernier_suivi_gagne: today, dernier_appel_at: nowIso });
    } catch (e) { ligne += ` (⚠️ ${e.message})`; }
    await sendTextMessage(from, ligne).catch(() => {});
    return avancer(from, session, 'suivi', closer);
  }

  if (action === 'perdu') {
    // Sous-menu → Perdu : écrit PERDU directement (aucun formulaire, aucune justification), puis avance.
    const p = await safeLoad();
    let ligne = `❌ ${p ? prospectLabel(p) : 'Lead'} → PERDU`;
    try {
      const r = await writeStatut(leadId, 'PERDU', closer); // écrit sous la clé DU closer
      if (!r.simulated) trieur.patchCacheLead(closer, leadId, { statut: 'PERDU', dernier_appel_at: new Date().toISOString() });
      if (r.simulated) ligne += ' (simulation)';
      else if (!r.ok) ligne += ` (⚠️ CRM : ${r.skippedReason || 'échec'})`;
    } catch (e) { ligne += ` (⚠️ ${e.message})`; }
    await sendTextMessage(from, ligne).catch(() => {});
    return avancer(from, session, 'perdu', closer);
  }

  if (action === 'nrp') {
    const p = await safeLoad();
    // Déduction NO_SHOW : un lead qui était en RDV_PRIS et ne répond pas = rdv manqué (NO_SHOW),
    // pas une tentative NRP. Déterministe, sans vocal. Sinon incrément NRP_1→2→3 (plancher NRP_3).
    const next = resolveNrpClick(p && p.statut);
    const noShow = next === 'NO_SHOW';
    let ligne = `${noShow ? '🚫' : '📵'} ${p ? prospectLabel(p) : 'Lead'} → ${next}${noShow ? ' (rdv manqué)' : ''}`;
    try {
      const r = await writeStatut(leadId, next, closer); // écrit sous la clé DU closer
      if (!r.simulated) trieur.patchCacheLead(closer, leadId, { statut: next, dernier_appel_at: new Date().toISOString() });
      if (r.simulated) ligne += ' (simulation)';
      else if (!r.ok) ligne += ` (⚠️ CRM : ${r.skippedReason || 'échec'})`;
    } catch (e) { ligne += ` (⚠️ ${e.message})`; }
    await sendTextMessage(from, ligne).catch(() => {});
    return avancer(from, session, 'nrp', closer);
  }

  if (action === 'repondu') {
    session.state = 'attente_vocal_repondu';
    session.tunnel_lead_id = leadId;
    await saveSession(from, session);
    const p = await safeLoad();
    await sendTextMessage(from, `🎙️ Dicte ton compte-rendu pour ${p ? prospectLabel(p) : 'ce lead'}.`).catch(() => {});
  }
}

// ---------------------------------------------- vocal rattaché (depuis handleCallAudio)

/**
 * Vocal post-"Répondu" : rattaché au lead du bouton (session.tunnel_lead_id), SANS matching par nom.
 * Appelé par handleCallAudio EN AMONT de son matching. Analyse → CRM → proposition de recap.
 * @returns {Promise<boolean>} true (audio pris en charge).
 */
async function handleRepondVocal(msg, session) {
  const from = msg.from;
  const leadId = session.tunnel_lead_id;
  const mimeType = msg.audio?.mime_type || 'audio/ogg';

  // Garde STRICTE : ce vocal déclenche une écriture CRM réelle (statut + note) → jamais sous
  // une mauvaise clé. Numéro inconnu → message + stop (on garde l'état pour un closer reconnu).
  const closer = await requireCloser(from);
  if (!closer) return true;

  let p;
  try { p = await loadProspect(leadId); }
  catch (e) { // erreur base transitoire → on garde l'état armé pour une redite
    await sendTextMessage(from, "⚠️ Souci base, redicte ton vocal.").catch(() => {});
    return true;
  }
  if (!p) { // lead réellement introuvable → on sort proprement de l'état, retour au tunnel
    session.state = 'idle'; delete session.tunnel_lead_id;
    await saveSession(from, session);
    await sendTextMessage(from, 'Lead introuvable, on continue.').catch(() => {});
    if (session.tunnel) { await showCurrentLead(from, session, closer); return true; }
    return true;
  }

  let buffer;
  try { buffer = await downloadMedia(msg.audio.id); }
  catch (e) { await sendTextMessage(from, "Échec du téléchargement du vocal, redicte.").catch(() => {}); return true; }

  let result;
  try { result = await processCall(buffer, msg.id, mimeType); }
  catch (e) {
    await sendTextMessage(from, "Analyse impossible, redicte ou clique un bouton.").catch(() => {});
    return true; // on garde l'état attente_vocal_repondu pour permettre une redite
  }
  if (!result || !result.analysis) {
    await sendTextMessage(from, result && result.feedback ? result.feedback : "Vocal trop court, redicte.").catch(() => {});
    return true;
  }

  // Chaîne existante : rattachement + planning (bloc 1) + écriture CRM statut/note.
  try { await linkCallToProspect(result.callId, leadId); } catch (e) { console.error('[tunnel] link KO:', e.message); }
  await applyLocalScheduling(result.callId, leadId).catch((e) => console.error('[tunnel] scheduling KO:', e.message));
  let crmBits = '';
  let r = null;
  try {
    r = await syncConfirmedCall(result.callId, p, closer); // écrit statut + note sous la clé DU closer
    crmBits = r.simulated ? ' (simulation CRM)' : (r.statutOk ? ` → ${r.statut}` : '');
  } catch (e) { crmBits = ' (⚠️ CRM voir logs)'; }
  // Patch cache trieur : dernier_appel_at + rdv/relance (écrits en local par applyLocalScheduling)
  // toujours ; statut seulement en écriture réelle. → getFileAppels reflète l'action tout de suite.
  const patch = { dernier_appel_at: new Date().toISOString() };
  if (result.analysis.rdv_datetime) patch.rdv_datetime = result.analysis.rdv_datetime;
  // Miroir d'applyLocalScheduling : échéance consommée par l'appel abouti (null si pas de
  // nouvelle date), PRÉSERVÉE si l'appel est un NRP (l'info venait du prospect).
  if (result.analysis.date_relance) patch.date_relance = result.analysis.date_relance;
  else if (!/^NRP/.test(result.analysis.statut_detecte || '')) patch.date_relance = null;
  if (r && r.statut && !r.simulated) patch.statut = r.statut;
  trieur.patchCacheLead(closer, leadId, patch);
  await sendTextMessage(from, `✅ ${prospectLabel(p)} traité${crmBits}.`).catch(() => {});

  // Proposition de recap (2 boutons) — l'avancée au lead suivant se fait après la réponse.
  session.state = 'tunnel_attente_recap';
  session.tunnel_recap = { leadId, callId: result.callId };
  delete session.tunnel_lead_id;
  await saveSession(from, session);
  const prenom = p.nom_contact ? String(p.nom_contact).split(/\s+/)[0] : 'ce lead';
  await sendQuickReplyButtons(from, `Besoin d'un recap pour ${prenom} ?`, [
    { id: `tunnel_recapoui_${leadId}`, title: '✅ Oui, un recap' },
    { id: `tunnel_recapnon_${leadId}`, title: '⏭️ Non, suivant' },
  ]).catch(() => {});
  return true;
}

module.exports = {
  handleTunnelText, handleTunnelButton, handleRepondVocal, handleRecapRetoucheVocal, handleRecapOuiNonVocal,
  // exposés pour tests
  startSprint, showCurrentLead, avancer, getDerniereNote, fetchLeadDetail, derniereNoteFrom, loadProspect,
};
