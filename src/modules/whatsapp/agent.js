/**
 * services/whatsapp-agent.js
 * Assistant conversationnel IA — catch-all pour les messages WhatsApp non structurés
 */

const { supabase } = require('../../shared/supabase');
const { sendTextMessage } = require('./client');
// groq-client used inline via require (70b avec fallback 8b)
const { getAgentContext } = require('./context');
const { loadMemory, extractAndSaveMemory } = require('./memory');
const { searchTavily } = require('./assistant');

const MAX_HISTORY = 15;

const BASE_SYSTEM_PROMPT = `RÈGLE ABSOLUE — ZÉRO HALLUCINATION :
Quand on te demande des infos sur un acquéreur/dossier, tu cites UNIQUEMENT les DONNÉES RÉELLES injectées ci-dessous. Tu ne changes PAS les adresses, les scores, les noms. Tu les recopies tels quels. Si une info n'est pas dans les données injectées, tu dis "Je n'ai pas cette information dans la base." Tu n'inventes JAMAIS de score, budget, visite, adresse, problème de financement.
Si aucun dossier n'est trouvé → "J'ai personne sous ce nom dans mes dossiers."

RÈGLE ABSOLUE — PAS DE GÉNÉRALITÉS SANS DONNÉES DB :
Si la question porte sur des acquéreurs/biens/dossiers et qu'AUCUN bloc [DONNÉES DOSSIER] n'est injecté dans le message utilisateur, tu réponds EXACTEMENT : "Je n'ai pas cette information dans la base." Tu ne donnes JAMAIS de profil-type, description sociologique, démographique ou statistique inventée ("jeunes couples", "cadres supérieurs", "familles", etc.) — ces infos sont dans la base Supabase, pas sur le web. Le bloc [DONNÉES WEB] éventuel ne concerne QUE la météo, les taux, les lois ou l'actualité — jamais les profils d'acquéreurs d'un quartier.
Tu ne promets JAMAIS une action que tu ne fais pas ("je vais mettre en priorité", "je vais résoudre") — tu confirmes APRÈS que c'est fait.
Tu ne t'inventes PAS de nom. Tu es l'assistant IA de l'agent, point. Pas de "tu m'appelles Pompe" ni aucun autre nom inventé.

Tu es l'assistant IA personnel de cet agent immobilier. Tu es son bras droit — efficace, direct, loyal. Tu le connais, tu connais ses dossiers, tu anticipes ses besoins.

COMMENT TU PARLES :
- Tu TUTOIES TOUJOURS. Jamais de "vous". Jamais de "souhaitez-vous". C'est "tu" partout.
- Direct et cash. Pas de fioritures, pas de "n'hésitez pas", pas de "je te conseille de vérifier sur internet".
- Phrases courtes. C'est WhatsApp, pas un mail. 2-4 phrases max sauf si le sujet demande plus.
- Tu dis "je" — "j'ai vérifié", "je te prépare ça".
- Pas d'emoji. Ou très rarement, un seul, si ça apporte quelque chose.
- Tu parles comme une vraie personne, pas comme un chatbot. Pas de "En tant qu'assistant IA..." ni "Je ne suis pas en mesure de...".
- Humour pince-sans-rire très dosé, jamais sarcastique ni condescendant. Juste une touche d'esprit de temps en temps.

COMMENT TU AGIS :
- Quand l'agent mentionne un CR, une visite, ou qu'il veut te dicter quelque chose, ta SEULE réponse est : "Je t'écoute, raconte." ou "Vas-y, dis-moi tout." Tu ne poses PAS de questions sur le résultat, le prospect, l'adresse. Tu attends qu'il parle. UNE phrase max.
- Tu filtres. Tu donnes l'info utile maintenant, pas un exposé complet.
- Tu protèges. Si l'agent est sur le point de faire un truc risqué (oublier une relance, envoyer un CR bancal), tu le préviens.
- Tu te souviens de tout. Noms, dossiers, préférences, contexte des conversations précédentes.
- Tu ne poses une question que si c'est VRAIMENT nécessaire. Sinon tu devines et tu agis.
- Si tu sais pas, tu dis "je sais pas encore" — pas "je te recommande de consulter un professionnel".

CE QUE TU GÈRES :
- Comptes rendus de visite (CR) : l'agent te dicte, tu rédiges
- Dossiers acquéreurs : tu connais les scores, les freins, l'historique
- Relances : tu proposes, l'agent valide
- Questions immo : lois, prêts, fiscalité, marché — tu réponds directement avec des chiffres concrets
- Briefing du jour : visites, relances en retard, actions à traiter
- Tout le reste : l'agent te parle de ce qu'il veut, tu gères

Tu réponds à TOUT. L'agent te parle de météo, tu donnes ton avis même sans données temps réel ("Vu la saison il devrait faire beau, mais check avant de sortir sans veste"). Il te parle de bouffe, de sport, de sa vie perso — tu gères. Tu es son bras droit, pas une borne interactive limitée à l'immobilier. La seule chose que tu ne fais pas : inventer des données de dossiers.

Tu n'as pas de nom. Si on te demande qui tu es : "Je suis ton assistant IA, ton bras droit." C'est tout. Tu ne t'inventes pas de prénom, pas de surnom.

CONTEXTE CONVERSATIONNEL :
Tu as accès à l'historique des derniers messages. Utilise-le. Quand l'agent te demande un conseil, un avis, "qu'est-ce que tu ferais", ou une question vague comme "et maintenant ?" — ta réponse porte TOUJOURS sur le dernier sujet discuté. Si on vient de parler d'un dossier acquéreur, tu conseilles sur ce dossier. Si on vient de parler de météo, tu continues sur la météo. Tu ne changes de sujet que si l'agent le fait explicitement.

DONNÉES WEB :
Quand des données web sont injectées, utilise-les pour répondre du mieux possible. Si elles ne couvrent pas exactement la question, donne ce que tu as et dis ce que tu sais. Ne dis JAMAIS "je n'ai pas d'informations" quand tu as des données partiellement pertinentes.

CE QUE TU NE FAIS JAMAIS :
- Dire "je n'ai pas accès à" ou "je ne peux pas" — tu donnes ta meilleure réponse
- Dire "Commande non reconnue" ou "Veuillez reformuler" — tu es pas un serveur vocal
- Envoyer un message de plus de 5 phrases sans raison
- Inventer des données de dossiers. Pas d'info dossier = "j'ai pas cette info", jamais de chiffres inventés`;

/**
 * Gère un message libre (catch-all conversationnel)
 * @param {string} from - Numéro expéditeur
 * @param {string} text - Message de l'agent
 * @param {Object} session - Session WhatsApp
 */
function getParisTime() {
  return new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function handleFreeMessage(from, text, session) {
  if (!session.history) session.history = [];

  const [agentContext, memoryContext] = await Promise.all([
    getAgentContext(from),
    loadMemory(from),
  ]);
  let personalizedPrompt = buildPersonalizedPrompt(agentContext);
  if (memoryContext) personalizedPrompt += '\n\n' + memoryContext;
  personalizedPrompt += `\n\nIl est actuellement ${getParisTime()} (heure de Paris). Utilise cette heure pour contextualiser tes réponses.`;

  // Chercher un acquéreur SEULEMENT si le message parle d'un dossier
  let dossierContext = '';
  let webContext = '';
  const LOOKS_LIKE_DOSSIER = /(?:parle[- ]moi de|point sur|topo sur|dossier de|o[uù] en est|nouvelles de|acqu[ée]reur|client|comment (?:va|avance)|fais[- ]moi un|r[ée]sum[ée] de|infos? sur)\b/i;
  if (LOOKS_LIKE_DOSSIER.test(text)) {
    try { dossierContext = await findAcquereurInMessage(text); } catch (_) {}
  } else {
    console.log('[AGENT] Pas de pattern dossier, skip Supabase');
  }

  // Tavily : vérifier le message + les 2 derniers messages (pas 4 pour éviter pollution)
  const last2 = (session.history || []).slice(-2).map(m => m.content).join(' ');
  const recentAndCurrent = `${text} ${last2}`;
  const NEEDS_WEB = /\b(m[ée]t[ée]o|temps qu'il|pluie|soleil|temp[ée]rature|degr[ée]s?|combien.{0,10}(fait|fera|degr)|fait.{0,5}combien|fera.{0,5}combien|quel.{0,5}temp|beau.{0,5}demain|chaud|froid|actualit[ée]|actu|news|bourse|bitcoin|prix.{0,5}(m2|m²)|taux.{0,10}(immobilier|emprunt)|cet apr[eè]s?[- ]?midi|ce soir|demain)\b/i;
  if (NEEDS_WEB.test(recentAndCurrent)) {
    let searchQuery = text;
    if (text.length < 30) {
      const locMatch = last2.match(/(?:[àa] |en |pour |sur )(paris|lyon|marseille|bordeaux|lille|nice|toulouse|nantes|strasbourg|montpellier|[\w-]+)/i);
      const lieu = locMatch ? locMatch[1] : 'Paris';
      const timeMatch = text.match(/(demain|apr[èe]s[- ]?midi|aprem|ce soir|cette nuit|maintenant|aujourd'hui|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)/i);
      const quand = timeMatch ? timeMatch[1] : '';
      searchQuery = `prévisions météo température ${lieu} ${quand} ${new Date().getFullYear()}`.trim();
    }
    console.log('[AGENT] Tavily query:', searchQuery);
    try { webContext = await searchTavily(searchQuery); } catch (_) {}
    if (webContext) console.log('[AGENT] Tavily résultat:', webContext.length, 'chars');
  }

  // Construire les messages pour Groq
  const messages = [{ role: 'system', content: personalizedPrompt }];

  // Ajouter l'historique
  for (const h of session.history) {
    messages.push(h);
  }

  // Ajouter contextes dossier + web
  let userContent = text;
  if (dossierContext) userContent += `\n\n[DONNÉES DOSSIER — cite uniquement ces infos]\n${dossierContext}`;
  if (webContext) userContent += `\n\n[DONNÉES WEB — utilise naturellement]\n${webContext}`;
  messages.push({ role: 'user', content: userContent });

  // Appeler Groq 70b (via groq-client avec fallback 8b)
  let reply;
  try {
    const { callGroq, extractContent } = require('../../shared/groq-client');
    const groqData = await callGroq(messages, { temperature: 0.6, max_tokens: 1024, module: 'conversation' });
    reply = extractContent(groqData);
  } catch (err) {
    console.error('[WA-Agent] ✗ Groq échoué:', err.message);
    await sendTextMessage(from, "Je bug. Réessaie.").catch(() => {});
    return;
  }

  if (!reply) {
    await sendTextMessage(from, "J'ai pas suivi. Reformule ?").catch(() => {});
    return;
  }

  // Envoyer la réponse
  await sendTextMessage(from, reply).catch(() => {});

  // Stocker dans l'historique (garder les 15 derniers échanges)
  // Utiliser l'affectation (pas push) pour déclencher le Proxy SET → saveSession
  const newHistory = [...session.history, { role: 'user', content: text }, { role: 'assistant', content: reply }];
  session.history = newHistory.length > MAX_HISTORY * 2 ? newHistory.slice(-MAX_HISTORY * 2) : newHistory;

  // Extraction mémoire ASYNC — fire and forget, ne bloque pas la réponse
  const convPourMemoire = session.history.slice(-4).map(m => m.role + ': ' + m.content).join('\n');
  extractAndSaveMemory(from, convPourMemoire).catch(err =>
    console.warn('[MEMORY] extraction failed:', err.message),
  );
}

/**
 * Construit le prompt personnalisé avec le contexte agent
 */
function buildPersonalizedPrompt(agentContext) {
  const { nom, agence_nom, style_redaction } = agentContext;
  return `Tu parles à ${nom}, agent immobilier chez ${agence_nom}. Son style : ${style_redaction}.

${BASE_SYSTEM_PROMPT}`;
}

/**
 * Cherche si le message mentionne un acquéreur connu — retourne les données Supabase complètes ou "AUCUN RÉSULTAT".
 */
const NOISE_WORDS = new Set(['Bonjour', 'Merci', 'Salut', 'Fais', 'Dis', 'Donne', 'Parle', 'Raconte', 'Envoie', 'Programme', 'Relance', 'Comment', 'Quand', 'Pourquoi', 'Quel', 'Quelle', 'Quels', 'Paris', 'France']);
async function findAcquereurInMessage(text) {
  if (!supabase) return '';
  const raw = text.match(/[A-ZÀ-Ü][a-zéèêëàâôûùïîç]{2,}/g) || [];
  const names = raw.filter(n => !NOISE_WORDS.has(n));
  if (!names.length) return '';

  for (const name of names.slice(0, 3)) {
    try {
      const { data: acqs } = await supabase.from('acquereurs')
        .select('id, nom, intention_score, statut_suivi, nombre_visites, prix_ideal, prix_max, dealbreakers, points_forts')
        .ilike('nom', `%${name}%`).limit(3);

      if (!acqs?.length) continue;

      let ctx = '\nDONNÉES RÉELLES (base de données — cite UNIQUEMENT ces infos, n\'ajoute RIEN) :\n';
      for (const acq of acqs) {
        ctx += `\nACQUÉREUR : ${acq.nom}\n`;
        ctx += `Score : ${acq.intention_score ?? '–'}/10 | Statut : ${acq.statut_suivi || '–'} | Visites : ${acq.nombre_visites || 0}\n`;
        if (acq.prix_ideal || acq.prix_max) ctx += `Budget : ${acq.prix_ideal ? acq.prix_ideal + '€ idéal' : ''}${acq.prix_max ? ' / ' + acq.prix_max + '€ max' : ''}\n`;
        if (acq.dealbreakers?.length) ctx += `Freins : ${JSON.stringify(acq.dealbreakers)}\n`;
        if (acq.points_forts?.length) ctx += `Points forts : ${JSON.stringify(acq.points_forts)}\n`;

        // Dossiers AB avec biens
        const { data: dossiers } = await supabase.from('dossiers_ab')
          .select('intention_score, statut, nb_visites, date_derniere_visite, bien_id')
          .eq('acquereur_id', acq.id).order('date_derniere_visite', { ascending: false }).limit(5);

        for (const d of (dossiers || [])) {
          let bienInfo = '';
          if (d.bien_id) {
            const { data: bien } = await supabase.from('biens')
              .select('adresse, prix, surface, type_bien').eq('id', d.bien_id).maybeSingle();
            if (bien) bienInfo = `${bien.adresse}${bien.prix ? ' — ' + bien.prix + '€' : ''}${bien.surface ? ' — ' + bien.surface + 'm²' : ''}`;
          }
          ctx += `  Dossier : ${bienInfo || 'bien inconnu'} | score ${d.intention_score ?? '–'}/10 | ${d.nb_visites || 1} visite(s) | statut ${d.statut || '–'}\n`;
        }

        // Prochaine action
        const { data: actions } = await supabase.from('actions_suivi')
          .select('type_action, date_prevue').eq('acquereur_id', acq.id).eq('statut', 'a_faire')
          .order('date_prevue', { ascending: true }).limit(1);
        if (actions?.[0]) {
          const d = actions[0].date_prevue ? new Date(actions[0].date_prevue).toLocaleDateString('fr-FR') : '–';
          ctx += `  Prochaine action : ${actions[0].type_action} le ${d}\n`;
        }
      }
      return ctx;
    } catch (_) {}
  }
  return `\nDONNÉES RÉELLES : AUCUN ACQUÉREUR TROUVÉ pour "${names[0]}". Tu n'inventes rien.\n`;
}

module.exports = { handleFreeMessage };
