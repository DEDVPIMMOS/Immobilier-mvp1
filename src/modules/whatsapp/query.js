/**
 * services/whatsapp-query.js
 * Interrogation dossier acquéreur × bien via WhatsApp
 */

const { supabase } = require('../../shared/supabase');
const { sendTextMessage, sendQuickReplyButtons } = require('./client');
const { getAgentByPhone } = require('../../shared/agentContext');
const errorLog = require('../../shared/error-logger');

// Patterns pour extraire le nom de l'acquéreur depuis le message
const QUERY_PATTERNS = [
  /(?:o[uù] en est|point sur|r[ée]sum[ée]|status|dossier|fiche)\s+(.+?)[\s?!.]*$/i,
  /^(.+?)\s+(?:o[uù] en est|status|dossier)[\s?!.]*$/i,
];

// Patterns pour détecter une requête de matching acquéreurs ↔ bien
// Min 3 chars dans la capture pour éviter "quels acquéreurs sont chauds"
// acqu[eé]r[eé]urs? : tolère acquéreurs / acquereurs / acqureurs (sans accents)
const MATCH_PATTERNS = [
  /quels?\s+acqu[eé]r[eé]urs?\s+(?:pour|sur)\s+(.{3,})$/i,
  /qui\s+(?:pourrait|serait)\s+(?:[êe]tre\s+)?int[ée]ress[ée]\s+par\s+(.{3,})$/i,
  /^matchs?\s+(?:pour|sur)\s+(.{3,})$/i,
  /acqu[eé]r[eé]urs?\s+pour\s+(?:le\s+bien\s+)?(.{3,})$/i,
  // Fallback : "... pour [le bien] (rue|avenue|boulevard|villa|impasse) X"
  /(?:pour|sur)\s+(?:le\s+bien\s+)?((?:rue|avenue|boulevard|villa|impasse)\s+\S+)/i,
];

function detectMatchQuery(text) {
  const t = String(text || '').trim();
  for (const p of MATCH_PATTERNS) {
    const m = t.match(p);
    if (m && m[1]) {
      const adresse = m[1].replace(/[\s?!.]+$/, '').trim();
      if (adresse.length >= 3) return adresse;
    }
  }
  return null;
}

// Un nom propre : au moins 2 mots, chacun commençant par une majuscule, pas de "rue/avenue/bd/..."
const NAME_PATTERN = /^[A-ZÀ-Ü][a-zà-ü]+(\s+[A-ZÀ-Ü][a-zà-ü]+)+$/;
const ADDRESS_KEYWORDS = /\b(rue|avenue|boulevard|bd|villa|impasse|place|allée|chemin|quai|cours|route)\b/i;

function looksLikeName(s) {
  if (!s) return false;
  if (ADDRESS_KEYWORDS.test(s)) return false;
  return NAME_PATTERN.test(s.trim());
}

async function handleMatchByAcquereurName(from, nom, agentId) {
  const { findBiensForAcquereur } = require('../matchmaker/matcher');
  // Lookup acquéreur par nom (fuzzy, scope agent + acq orphelins)
  let q = supabase.from('acquereurs')
    .select('id, nom, prix_ideal, prix_max, intention_score, statut_suivi, dealbreakers, objections, points_forts, profil_social, date_prochaine_relance, agent_id')
    .ilike('nom', `%${nom}%`)
    .limit(1);
  if (agentId) q = q.or(`agent_id.eq.${agentId},agent_id.is.null`);
  const { data: acqs } = await q;
  const acq = acqs?.[0];
  if (!acq) {
    await sendTextMessage(from, `Acquéreur « ${nom} » introuvable dans le CRM.`).catch(() => {});
    return;
  }
  const { fort, moyen } = await findBiensForAcquereur(acq, agentId);
  const all = [...(fort || []), ...(moyen || [])].slice(0, 5);
  if (all.length === 0) {
    await sendTextMessage(from, `Aucun bien correspondant pour ${acq.nom}.`).catch(() => {});
    return;
  }
  const header = `🎯 Biens compatibles pour ${acq.nom} (${all.length}) :`;
  const body = all.map(r => {
    const icon = r.score >= 70 ? '🔴' : '🟡';
    const prix = r.bien?.prix ? `${Number(r.bien.prix).toLocaleString()}€` : '–';
    const pieces = r.bien?.nb_pieces ? `${r.bien.nb_pieces}P` : '';
    const bits = [prix, pieces].filter(Boolean).join(' · ');
    return `${icon} ${r.bien?.adresse || '?'} — ${bits}\n   score ${r.score}/100`;
  }).join('\n\n');
  await sendTextMessage(from, `${header}\n\n${body}`).catch(() => {});
}

async function handleMatchQuery(from, adresse) {
  try {
    const { findMatchesForBienByAdresse } = require('../matchmaker/matcher');
    const { notifyMatchs } = require('../matchmaker/notifier');
    const agent = await getAgentByPhone(from);
    const agentId = agent?.id || null;

    // Si la capture ressemble à un nom propre → routage vers findBiensForAcquereur
    if (looksLikeName(adresse)) {
      await handleMatchByAcquereurName(from, adresse, agentId);
      return;
    }

    const result = await findMatchesForBienByAdresse(adresse, agentId);
    if (!result) {
      await sendTextMessage(from, `Aucun bien trouvé pour « ${adresse} ».`).catch(() => {});
      return;
    }
    if ((result.fort?.length || 0) === 0 && (result.moyen?.length || 0) === 0) {
      await sendTextMessage(from, `🎯 ${result.bien.adresse}\nAucun acquéreur ne matche (seuil 50).`).catch(() => {});
      return;
    }
    await notifyMatchs(result.bien, { fort: result.fort, moyen: result.moyen }, from);
  } catch (err) {
    errorLog.log('query.match', err);
    console.error('[QUERY-MATCH] ✗', err.message);
    await sendTextMessage(from, 'Erreur recherche matchs.').catch(() => {});
  }
}

function cleanQuery(text) {
  return text
    .replace(/s'il (vous|te) pla[iî]t|stp|svp|merci|dis[- ]moi|parle[- ]moi de|fais[- ]moi un (point|topo|r[ée]sum[ée]) sur|c'est quoi le dossier de|donne[- ]moi|raconte[- ]moi/gi, '')
    .replace(/\s+/g, ' ').trim();
}

function isQueryMessage(text) {
  const lower = text.toLowerCase().trim();
  return /(?:o[uù] en est|point sur|r[ée]sum[ée]|status|dossier|fiche)/i.test(lower);
}

function extractName(text) {
  // Étape 1 : extraire après un pattern connu
  const patterns = [
    /(?:parle[- ]moi de|un (?:point|topo|r[ée]sum[ée]) sur|le dossier (?:de |du )?|o[uù] en est|des nouvelles de|je (?:te )?parle de)\s*(?:l'acqu[ée]reur\s+|le client\s+|monsieur\s+|madame\s+|m\.\s*|mme\s+)?(\w[\w-]*)/i,
    /(?:acqu[ée]reur|client|dossier)\s+(\w[\w-]*)/i,
    /(?:comment (?:va|avance)|que sais[- ]tu sur|tu connais)\s+(\w[\w-]*)/i,
  ];
  const noise = new Set(['le', 'la', 'les', 'de', 'du', 'des', 'son', 'sa', 'ses', 'un', 'une', 'ce', 'cette', 'mon', 'ma', 'mes', 'ils', 'elles', 'lui', 'nous', 'vous', 'dossier', 'point', 'topo', 'faire', 'savoir', 'sur', 'dans', 'pour', 'avec']);
  for (const p of patterns) {
    const m = text.match(p);
    if (m?.[1] && !noise.has(m[1].toLowerCase()) && m[1].length > 1) return m[1].trim();
  }

  // Étape 2 : fallback — retirer les mots parasites, prendre le dernier mot restant
  const cleaned = text
    .replace(/s'il (?:te|vous) pla[iî]t|stp|svp|merci|est[- ]ce que/gi, '')
    .replace(/(?:parle|dis|fais|donne|montre|raconte)[- ](?:moi|nous)/gi, '')
    .replace(/\b(?:un|une|le|la|les|de|du|des|sur|son|sa|ses|ce|cette|mon|ma|mes|que|qui|quoi|comment|o[uù]|est|point|topo|dossier|acqu[ée]reur|client|r[ée]sum[ée]|nouvelles|veux|peux|connais|savoir)\b/gi, '')
    .replace(/\s+/g, ' ').trim();
  if (cleaned.length > 1) return cleaned.split(' ').pop();
  return null;
}

/**
 * Gère une interrogation dossier acquéreur
 * @param {string} from - Numéro expéditeur
 * @param {string} text - Message texte
 * @returns {Object|null} - { acquereurId } si résumé envoyé, null sinon
 */
async function handleDossierQuery(from, text) {
  if (!supabase) {
    await sendTextMessage(from, 'Base de données non configurée.').catch(() => {});
    return null;
  }

  // Si la phrase est une requête de matching ("quels acquéreurs pour [adresse]"),
  // on dispatche AVANT extractName (sinon "Daguerre" serait pris comme nom d'acquéreur)
  const adresseMatch = detectMatchQuery(text);
  if (adresseMatch) {
    await handleMatchQuery(from, adresseMatch);
    return null;
  }

  let nom = extractName(text);

  // Fallback : chercher un nom dans l'historique récent si pas trouvé (résout "son dossier" = Martinet)
  if (!nom || /^(son|sa|ses|ce|cet|cette|lui|elle|le|la)$/i.test(nom)) {
    try {
      const { getSession } = require('./session-store');
      const session = await getSession(from);
      const recentText = (session?.history || []).slice(-6).map(m => m.content).join(' ');
      const NOISE = new Set(['Bonjour', 'Merci', 'Salut', 'Fais', 'Dis', 'Paris', 'France', 'Donne', 'Parle']);
      const names = (recentText.match(/[A-ZÀ-Ü][a-zéèêëàâôûùïîç]{2,}/g) || []).filter(n => !NOISE.has(n));
      if (names.length) { nom = names[names.length - 1]; console.log(`[QUERY] nom résolu depuis historique: ${nom}`); }
    } catch (_) {}
  }

  if (!nom) {
    await sendTextMessage(from, "Dis-moi le nom de l'acquéreur.").catch(() => {});
    return null;
  }

  try {
    const { data: acquereurs, error: findErr } = await supabase
      .from('acquereurs').select('id, nom, intention_score, nombre_visites, statut_suivi')
      .ilike('nom', `%${nom}%`).limit(5);

    if (findErr) throw findErr;

    if (!acquereurs || acquereurs.length === 0) {
      await sendTextMessage(from, `J'ai personne sous le nom « ${nom} ».`).catch(() => {});
      return null;
    }

    // Plusieurs résultats → boutons de choix (max 3 pour WhatsApp)
    if (acquereurs.length > 1) {
      const buttons = acquereurs.slice(0, 3).map((a) => ({
        id: `query_acq_${a.id}`,
        title: (a.nom || '').slice(0, 20),
      }));
      await sendQuickReplyButtons(from, `${acquereurs.length} acquéreurs trouvés :`, buttons).catch(() => {});
      return null;
    }

    // Un seul résultat → envoyer le résumé
    const acq = acquereurs[0];
    return await sendDossierSummary(from, acq.id);
  } catch (err) {
    console.error('[WA-QUERY] ✗ Erreur recherche:', err.message);
    await sendTextMessage(from, 'Erreur lors de la recherche. Réessaie.').catch(() => {});
    return null;
  }
}

/**
 * Envoie le résumé complet d'un dossier acquéreur
 * @returns {{ acquereurId: string }} pour stocker en session
 */
async function sendDossierSummary(from, acquereurId) {
  try {
    // Récupérer acquéreur
    const { data: acq, error: acqErr } = await supabase
      .from('acquereurs').select('id, nom, intention_score, nombre_visites, statut_suivi, action_suggeree')
      .eq('id', acquereurId).single();

    if (acqErr || !acq) {
      await sendTextMessage(from, 'Acquéreur introuvable.').catch(() => {});
      return null;
    }

    // Dossier AB le plus récent (avec adresse du bien)
    const { data: dossiers } = await supabase
      .from('dossiers_ab').select('id, bien_id, nb_visites, intention_score, statut, dernier_job_id, date_derniere_visite')
      .eq('acquereur_id', acquereurId)
      .order('date_derniere_visite', { ascending: false, nullsFirst: false })
      .limit(1);

    const dossier = dossiers?.[0] || null;
    let adresse = 'Non renseignée';
    let crInterne = null;

    if (dossier?.bien_id) {
      const { data: bien } = await supabase
        .from('biens').select('adresse').eq('id', dossier.bien_id).single();
      if (bien) adresse = bien.adresse;
    }

    // Dernier CR interne
    if (dossier?.dernier_job_id) {
      const { data: job } = await supabase
        .from('jobs').select('output_internal').eq('id', dossier.dernier_job_id).single();
      if (job) crInterne = job.output_internal;
    }

    // Actions en cours
    const { data: actions } = await supabase
      .from('actions_suivi').select('type_action, date_prevue, note')
      .eq('acquereur_id', acquereurId).eq('statut', 'a_faire')
      .order('date_prevue', { ascending: true }).limit(3);

    // Construire le résumé
    const score = dossier?.intention_score ?? acq.intention_score ?? '–';
    const statut = dossier?.statut || acq.statut_suivi || '–';
    const nbVisites = dossier?.nb_visites || acq.nombre_visites || 0;
    const dateVisite = dossier?.date_derniere_visite
      ? new Date(dossier.date_derniere_visite).toLocaleDateString('fr-FR')
      : '–';

    let summary = `📋 *${acq.nom} × ${adresse}*\n\n`;
    summary += `Score : ${score}/10 — ${statut}\n`;
    summary += `Dernière visite : ${dateVisite}\n`;
    summary += `Nb visites : ${nbVisites}\n`;

    if (actions && actions.length > 0) {
      summary += '\n*Prochaines actions :*\n';
      for (const a of actions) {
        const d = a.date_prevue ? new Date(a.date_prevue).toLocaleDateString('fr-FR') : '–';
        summary += `• ${a.type_action || 'relance'} — ${d}\n`;
      }
    } else {
      summary += '\n_Aucune action en cours._\n';
    }

    if (crInterne) {
      const signal = crInterne.slice(0, 150).replace(/\n/g, ' ');
      summary += `\n*Dernier signal :* ${signal}${crInterne.length > 150 ? '…' : ''}\n`;
    }

    const reco = buildRecommendation(score, statut, actions);
    if (reco) summary += `\n*Recommandation :* ${reco}`;

    await sendTextMessage(from, summary).catch(() => {});

    // Boutons d'action
    await sendQuickReplyButtons(from, 'Que veux-tu faire ?', [
      { id: 'programmer_relance', title: 'Programmer relance' },
      { id: 'voir_cr_complet', title: 'Voir CR complet' },
      { id: 'nouvelle_visite_dossier', title: 'Nouvelle visite' },
    ]).catch(() => {});

    return { acquereurId: acq.id, bienId: dossier?.bien_id, dernierJobId: dossier?.dernier_job_id, adresse };
  } catch (err) {
    console.error('[WA-QUERY] ✗ Erreur résumé:', err.message);
    await sendTextMessage(from, 'Erreur lors de la récupération du dossier. Réessaie.').catch(() => {});
    return null;
  }
}

/**
 * Recommandation basée sur le score et le statut
 */
function buildRecommendation(score, statut, actions) {
  const s = typeof score === 'number' ? score : parseInt(score, 10);
  if (isNaN(s)) return 'Pas assez de données pour recommander.';

  const hasActions = actions && actions.length > 0;
  if (s >= 8) return hasActions ? 'Acquéreur chaud — exécuter les relances rapidement.' : 'Acquéreur chaud — programmer une relance urgente !';
  if (s >= 5) return hasActions ? 'Intéressé — suivre les actions planifiées.' : 'Intéressé — relancer pour maintenir le lien.';
  if (s >= 2) return 'Pas convaincu — attendre ou proposer un autre bien.';
  return 'Perdu — archiver ou tenter un dernier contact.';
}

/**
 * Gère le bouton "programmer_relance" depuis un résumé dossier
 */
async function handleProgrammerRelance(from, session) {
  if (!supabase || !session.lastQueryAcquereurId) {
    await sendTextMessage(from, 'Pas de dossier en contexte.').catch(() => {});
    return;
  }

  try {
    const j3 = new Date();
    j3.setDate(j3.getDate() + 3);

    await supabase.from('actions_suivi').insert({
      acquereur_id: session.lastQueryAcquereurId,
      bien_id: session.lastQueryBienId || null,
      type: 'relance',
      type_action: 'relance',
      statut: 'a_faire',
      date_prevue: j3.toISOString(),
      note: 'Relance programmée depuis WhatsApp',
      delai: 'J+3',
    });

    await sendTextMessage(from, `✅ Relance programmée dans 3 jours (${j3.toLocaleDateString('fr-FR')}).`).catch(() => {});
  } catch (err) {
    console.error('[WA-QUERY] ✗ Erreur relance:', err.message);
    await sendTextMessage(from, 'Erreur lors de la programmation. Réessaie.').catch(() => {});
  }
}

/**
 * Gère le bouton "voir_cr_complet"
 */
async function handleVoirCRComplet(from, session) {
  if (!supabase || !session.lastQueryDernierJobId) {
    await sendTextMessage(from, 'Pas de CR disponible pour ce dossier.').catch(() => {});
    return;
  }

  try {
    const { data: job } = await supabase
      .from('jobs').select('output_internal').eq('id', session.lastQueryDernierJobId).single();

    if (!job?.output_internal) {
      await sendTextMessage(from, 'Aucune note interne enregistrée pour ce dossier.').catch(() => {});
      return;
    }

    await sendTextMessage(from, '📝 *Notes internes complètes :*\n\n' + job.output_internal).catch(() => {});
  } catch (err) {
    console.error('[WA-QUERY] ✗ Erreur CR complet:', err.message);
    await sendTextMessage(from, 'Erreur lors de la récupération du CR.').catch(() => {});
  }
}

module.exports = {
  isQueryMessage,
  handleDossierQuery,
  sendDossierSummary,
  handleProgrammerRelance,
  handleVoirCRComplet,
  detectMatchQuery,
  handleMatchQuery,
};
