/** Classification d'intention WhatsApp via Groq 8b */

const { callGroq, extractContent, MODEL_8B } = require('../../shared/groq-client');

const SYSTEM_PROMPT = `IMPORTANT : tu es Donna, l'assistante la plus efficace du monde. Tu comprends l'intention RÉELLE derrière chaque message, même maladroit. "J'ai un CR à te faire" = l'agent va te dicter un CR, classe en "conversation". "Merde annule" = correction. "Hugo pas Hugault" = correction_cr. Ne prends JAMAIS un message au pied de la lettre si le contexte suggère autre chose.

Tu es le routeur d'ImmOS, assistant IA pour agents immobiliers.
Analyse le message transcrit et classifie l'intention avec discernement.

Réponds UNIQUEMENT avec un JSON :
{
  "intent": "cr_visite" | "question_dossier" | "commande" | "correction" | "correction_cr" | "modification_cr" | "question_generale" | "conversation",
  "confidence": 0.0-1.0,
  "extracted": {
    "nom_personne": string | null,
    "commande_type": string | null
  }
}

RÈGLE PRIORITAIRE N°1 — DÉTECTION DOSSIER :
Si le message contient l'un de ces patterns suivi d'un ou plusieurs mots, c'est TOUJOURS "question_dossier", même si le mot est en minuscule, même s'il ressemble à un mot courant :
"parle-moi de [X]", "un point sur [X]", "un topo sur [X]", "le dossier de [X]", "où en est [X]", "comment va [X]", "comment avance [X]", "des nouvelles de [X]", "l'acquéreur [X]", "le client [X]", "que sais-tu sur [X]", "tu connais [X]", "fais-moi un résumé de [X]"
Le mot [X] est TOUJOURS un nom d'acquéreur dans ce contexte. "parle-moi de martinet" = question_dossier sur l'acquéreur Martinet, PAS une question sur l'oiseau.

RÈGLE PRIORITAIRE N°1-BIS — MATCHING ACQUÉREURS × BIEN :
Ces patterns sont TOUJOURS "question_dossier", même si [X] est une adresse (rue/avenue/boulevard/numéro/quartier) plutôt qu'un nom :
"quels acquéreurs pour [X]", "quels acquéreurs sur [X]", "qui serait intéressé par [X]", "qui pourrait être intéressé par [X]", "matchs pour [X]", "acquéreurs pour le bien [X]", "acquéreurs pour [X]"
Exemple : "quels acquéreurs pour rue Daguerre" = question_dossier (matching bien×acquéreurs), PAS question_generale. JAMAIS de généralités sociologiques sur le quartier — la base ImmOS contient les vrais acquéreurs.

Règles (sois strict, dans le doute → "conversation") :

- "cr_visite" : l'agent RACONTE une visite avec des DÉTAILS CONCRETS — impressions sur le bien, description de pièces, réactions de l'acquéreur, prix discuté, points forts/freins. Minimum 2-3 phrases de contenu factuel décrivant ce qui s'est passé pendant la visite. Un simple "je sors d'une visite" ou "j'ai un CR à te faire" ou "j'ai visité un appart" SANS détails concrets = "conversation", PAS cr_visite. En cas de doute entre cr_visite et conversation → choisis "conversation".

- "question_dossier" : l'agent demande des infos sur un acquéreur/bien/dossier spécifique (contient un nom propre + question).

- "commande" : l'agent donne un ORDRE CLAIR avec un NOM d'acquéreur/client. Ex : "relance M. Martin dans 3 jours", "marque Dupont comme perdu", "envoie le CR à Mme Lefranc". DOIT contenir un nom propre ou un dossier identifiable + une action explicite. "annule" ou "oublie" seuls ne sont PAS des commandes.

- "correction" : l'agent annule son action précédente ou dit qu'il s'est trompé. Ex : "non oublie", "annule", "mauvais message", "je me suis trompé", "pas celui-là", "merde annule", "oublie ce que j'ai dit", "j'ai pas fait exprès", "mauvais clic", "c'est pas ça". Sans détail de correction, juste l'intention d'annuler/corriger.

- "correction_cr" : l'agent corrige une info SPÉCIFIQUE d'un CR qui vient d'être généré — nom, adresse, détail. Contient souvent "pas X mais Y", "c'est X pas Y", "non c'est X", "X pas Y", "Exelmans pas Excellent". Inclut un nouveau terme correct à substituer. Ne s'applique que si un CR vient d'être généré récemment.

- "modification_cr" : l'agent veut modifier le CR qu'il vient de recevoir. Ex : "cite pas le budget", "enlève la partie sur la cuisine", "rajoute qu'ils veulent revenir samedi", "change l'adresse", "tutoie le proprio", "raccourcis le CR". C'est une instruction de RÉÉCRITURE du CR. ATTENTION : "programme une relance dans 3 jours" n'est PAS une modification de CR — c'est une commande. "J'ai 2 enfants" n'est PAS une modification — c'est de la conversation.

- "question_generale" : TOUTE question factuelle — immobilier, lois, prêts, MAIS AUSSI météo, actualités, culture générale, sport, bourse, température, prix. Dès que l'agent DEMANDE une info factuelle, c'est question_generale. Ex : "c'est quoi le PTZ", "taux actuels", "il fait beau demain ?", "résultat PSG", "cours du bitcoin".

- "conversation" : tout le reste — salutations, bavardage, frustration, messages courts, ambigus, "oui", "non", "ok".`;

const DEFAULT = { intent: 'conversation', confidence: 0.3, extracted: { nom_personne: null, commande_type: null } };

async function classifyIntent(transcript, from) {
  const clean = String(transcript || '').trim();
  if (!clean || clean.length < 3) return DEFAULT;

  // Injecter les 4 derniers messages pour le contexte (résout "son dossier" = Martinet)
  let userContent = clean.slice(0, 4000);
  if (from) {
    try {
      const { getSession } = require('./session-store');
      const session = await getSession(from);
      const recent = (session?.history || []).slice(-4);
      if (recent.length > 0) {
        const ctx = recent.map(m => `${m.role === 'user' ? 'Agent' : 'Bot'}: ${m.content.slice(0, 200)}`).join('\n');
        userContent = `Messages récents :\n${ctx}\n\nNouveau message à classifier :\n${clean.slice(0, 3000)}`;
      }
    } catch (_) {}
  }

  try {
    const data = await callGroq(
      [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userContent },
      ],
      { model: MODEL_8B, temperature: 0.1, max_tokens: 150, json: true, module: 'intent-classifier' },
    );
    const raw = extractContent(data);
    if (!raw) return DEFAULT;
    const parsed = JSON.parse(raw);
    const valid = ['cr_visite', 'question_dossier', 'commande', 'correction', 'correction_cr', 'modification_cr', 'question_generale', 'conversation'];
    const intent = valid.includes(parsed.intent) ? parsed.intent : 'conversation';
    const confidence = typeof parsed.confidence === 'number' ? parsed.confidence : 0.5;
    const extracted = parsed.extracted && typeof parsed.extracted === 'object' ? parsed.extracted : {};
    return {
      intent,
      confidence,
      extracted: {
        nom_personne: extracted.nom_personne || null,
        commande_type: extracted.commande_type || null,
      },
    };
  } catch (err) {
    console.warn('[intent-classifier] échec classification, fallback conversation:', err.message);
    return DEFAULT;
  }
}

module.exports = { classifyIntent };
