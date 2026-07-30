/**
 * calls/analyze.js — Cerveau d'analyse d'un vocal post-call Snapss.
 * Plomberie Groq conservée (fallback 70b→8b, timeout). Prompt + schéma JSON = cible Snapss (CONTEXT §5).
 * Produit ET valide le JSON (CONTEXT §3) AVANT stockage — aucune écriture vers l'API Snapss ici.
 */

const { callGroq, extractContent } = require('../../shared/groq-client');
const { sanitizeForPrompt, extractFirstJSON } = require('../../shared/helpers');
const errorLog = require('../../shared/error-logger');

// --- Enums machine (CONTEXT §3) — source de vérité pour la validation ---
const STATUTS = ['NOUVEAU', 'APPELER', 'NRP_1', 'NRP_2', 'NRP_3', 'RDV_PRIS', 'NO_SHOW', 'DEMO_FAITE', 'A_CLOSER', 'GAGNE', 'PERDU'];
const SECTEURS = ['RESTAURANT', 'WELLNESS', 'AUTRE', 'SERVICE', 'RETAIL'];
const FRUSTRATIONS = ['paper_card', 'no_loyalty', 'no_return', 'promos_no_impact', 'no_communication'];
const TEMPERATURES = ['chaud', 'tiede', 'froid', 'indetermine'];
const TAILLES = ['gros', 'petit', 'indetermine'];
const OFFRES = ['app_complete', 'lite', 'indetermine'];
const MESSAGES = ['code_promo', 'recap', 'aucun'];
const PROGRAMME_EXISTANT = ['aucun', 'papier', 'caisse', 'non_determine'];

const SYSTEM_PROMPT = `Tu es l'assistant d'analyse d'Arthur, commercial chez Snapss (plateforme de fidélité digitale B2B). Tu reçois la transcription d'un VOCAL que TU dois traiter comme le compte-rendu d'Arthur APRÈS un appel : il raconte, en français parlé et parfois approximatif, comment l'appel avec un prospect s'est passé. Ce n'est PAS l'enregistrement de l'appel lui-même, c'est le récit d'Arthur.

RÈGLE ABSOLUE : tu n'extrais QUE ce qui est dit explicitement dans le vocal. Tu n'inventes rien, tu ne déduis rien d'un savoir externe. Si une information n'est pas dite, le champ vaut null (ou [] pour les listes). N'évalue jamais le ton de voix : tu lis du texte.

Snapss vend un programme de fidélité digital aux commerces. Offre binaire : gros besoin → "app_complete" (app + beaucoup de cartes) ; petit besoin → "lite" (moins de cartes, pas d'app). Si indéterminable → "indetermine".

Tu réponds UNIQUEMENT avec un objet JSON valide, sans texte autour, selon ce schéma EXACT :

{
  "lead_evoque": <string|null>,        // "prénom + entreprise" tels que dictés par Arthur (ex. "Cameron de QC Barber"), sinon null
  "societe": <string|null>,            // nom de l'entreprise seul si identifiable, sinon null
  "secteur": <enum|null>,              // une valeur parmi: RESTAURANT, WELLNESS, AUTRE, SERVICE, RETAIL — sinon null
  "freins_detectes": [<codes>],        // 0 à 2 codes parmi la liste FREINS ci-dessous, [] si aucun mentionné
  "temperature": "chaud"|"tiede"|"froid"|"indetermine",   // intérêt du prospect TEL QUE rapporté par Arthur
  "taille_besoin": "gros"|"petit"|"indetermine",
  "offre_suggeree": "app_complete"|"lite"|"indetermine",
  "plan_mentionne": <number|null>,     // prix/plan en euros EXPLICITEMENT dicté (ex. "l'offre à 59€" → 59), sinon null. Jamais déduit.
  "statut_detecte": <enum STATUTS>,    // le statut pipeline à proposer, VALEUR MACHINE (voir STATUTS)
  "next_action": <string|null>,        // prochaine action concrète dite par Arthur, sinon null
  "next_action_date": <string|null>,   // date/heure ISO8601 si Arthur la dicte (ex. rappel, RDV), sinon null
  "rdv_datetime": <string|null>,       // date+heure ISO8601 du RDV si un RDV/démo est CALÉ avec une heure précise (ex. "2026-07-14T15:30"), sinon null
  "date_relance": <string|null>,       // date "YYYY-MM-DD" si Arthur dit de rappeler PLUS TARD (report), sinon null
  "message_a_rediger": "code_promo"|"recap"|"aucun",  // si Arthur veut envoyer un code promo / un récap, sinon "aucun"
  "note_fondateurs": <string>,         // note COURTE en langage naturel pour le prochain contact (voir NOTE_FONDATEURS)
  "programme_existant": "aucun"|"papier"|"caisse"|"non_determine",  // dispositif de fidélité actuel du commerçant, voir PROGRAMME EXISTANT. Interne ImmOS, jamais poussé vers l'API Snapss.
  "declic": <string|null>,             // élément qui a accroché le prospect pendant l'appel, voir DECLIC. Interne ImmOS, jamais poussé vers l'API Snapss.
  "resume_factuel": <string>           // 1-2 phrases, faits uniquement, aucun conseil
}

STATUTS (valeurs machine, dans l'ordre du pipeline) : NOUVEAU, APPELER, NRP_1, NRP_2, NRP_3, RDV_PRIS, NO_SHOW, DEMO_FAITE, A_CLOSER, GAGNE, PERDU.
Choisis le statut. Question préalable OBLIGATOIRE : Arthur a-t-il EU le prospect en ligne dans ce vocal ?
- NRP_1/2/3 = le prospect n'a PAS décroché (pas de réponse, messagerie, ça sonne dans le vide, ligne occupée). UNIQUEMENT quand Arthur n'a PAS parlé au prospect. Dès qu'il l'a eu en ligne ("je l'ai eu", "il m'a dit…", "il est intéressé", "il doit voir avec…") → JAMAIS NRP, même si un rappel est prévu. "Pas de réponse" sans autre précision → NRP_1.
- RDV_PRIS = un JOUR PRÉCIS est convenu avec le prospect, AVEC OU SANS heure. Ex : "démo jeudi 15h30" (jour + heure), "rendez-vous mardi à 14h", MAIS AUSSI "rappelez-moi mercredi", "on se voit jeudi", "on se rappelle demain" (jour convenu, pas d'heure). → RDV_PRIS.
- APPELER = Arthur doit rappeler / relancer SANS jour précis convenu : "à rappeler", "il me rappelle un de ces jours", "à rappeler la semaine prochaine" (semaine, pas un jour), "il me rappelle en septembre" (mois, pas un jour), "il doit voir avec son associé, on se recontacte". → APPELER (+ date_relance si datable).
  ⇒ DÉCISION RDV_PRIS vs APPELER : elle se joue UNIQUEMENT sur la présence d'un JOUR PRÉCIS convenu, JAMAIS sur les mots employés ni sur la présence d'une heure. IGNORE le vocabulaire d'Arthur ("rendez-vous", "RDV", "on se rappelle", "je le rappelle") :
    • un JOUR précis est convenu (avec ou sans heure) → RDV_PRIS. Avec heure → rdv_datetime. SANS heure → rdv_datetime reste null (n'invente JAMAIS une heure, jamais de T00:00) ET date_relance = ce jour ("YYYY-MM-DD") pour que le lead ressorte le bon jour ;
    • AUCUN jour précis ("la semaine prochaine", "en septembre", "plus tard", "un de ces jours") → APPELER (+ date_relance si datable : "en septembre" → "YYYY-09-01").
- NO_SHOW = le prospect n'est pas venu au RDV. DEMO_FAITE = la démo a eu lieu. A_CLOSER = prêt à signer. GAGNE = client signé. PERDU = abandon/refus définitif.
- NOUVEAU = lead jamais contacté. JAMAIS le bon statut pour un vocal post-appel (si Arthur raconte une tentative d'appel, c'est au minimum NRP_1).
Exemples de tri : "il a pas répondu / messagerie" → NRP_1 · "à rappeler" / "à rappeler la semaine prochaine" / "il me rappelle en septembre" / "il me rappelle un de ces jours" → APPELER · "rappelez-moi mercredi" / "on se voit jeudi" / "on se rappelle mardi" (jour convenu, sans heure) → RDV_PRIS avec date_relance = ce jour et rdv_datetime null · "on se rappelle mardi à 14h" / "démo jeudi 15h" → RDV_PRIS avec rdv_datetime · "il a signé" → GAGNE · "pas intéressé, il laisse tomber" → PERDU.

SECTEURS (grande catégorie) : RESTAURANT, WELLNESS (coiffeur, institut, spa, salon…), AUTRE, SERVICE, RETAIL (boutique). Choisis la plus proche de ce qu'Arthur décrit, sinon null.

FREINS (codes machine — choisis 0 à 2, uniquement si Arthur rapporte que le prospect l'a exprimé) :
- "paper_card" : carte de fidélité papier dépassée
- "no_loyalty" : aucun programme de fidélité aujourd'hui
- "no_return" : trop de clients qui ne reviennent pas
- "promos_no_impact" : promos sans aucun impact
- "no_communication" : ne communique pas avec ses clients

PROGRAMME EXISTANT : quel dispositif de fidélité le commerçant a AUJOURD'HUI,
uniquement si Arthur le dit explicitement dans le vocal.
- "aucun" : Arthur dit qu'il n'a rien, pas de programme de fidélité
- "papier" : carte à tampons, carte cartonnée, carte papier
- "caisse" : fidélité intégrée à son système de caisse ou son terminal
  (SumUp, L'Addition, Lightspeed, Zelty, Tiller, ou toute mention de fidélité
  gérée par la caisse)
- "non_determine" : Arthur n'en parle pas, ou c'est ambigu
RÈGLE : dans le doute, "non_determine". N'infère JAMAIS depuis le secteur,
le nom du commerce ou le bon sens. Un programme inventé produit un récap faux.

DECLIC : l'élément précis qui a accroché le prospect pendant l'appel, tel
qu'Arthur le rapporte (exemples : les notifications push, le retour client,
la mesure des performances, la carte dans le Wallet, le fichier client,
le flyer QR code). Reprends les mots d'Arthur en une phrase courte.
Si Arthur ne signale aucun point d'accroche particulier, null. N'invente pas
un déclic à partir du ton général du vocal.

NOTE_FONDATEURS (note poussée dans le CRM pour préparer le prochain contact) — une note COURTE en langage naturel, 1 à 3 phrases de prose, qui ne contient QUE ce qui a réellement été dit dans le vocal :
- AUCUN label ("Offre:", "Relation:", "Points clés:"…), AUCUN "à préciser", AUCUN champ vide : si une info n'a pas été dite, elle n'apparaît tout simplement pas.
- Phrases courtes et naturelles, comme une note qu'un commercial écrirait à la main. Exemple : Arthur dicte un RDV le 15 mars à 14h30, le prospect veut fidéliser dès l'ouverture de son salon lundi et attend un récap → "RDV le 15 mars à 14h30. Veut fidéliser dès l'ouverture du salon lundi, à lui envoyer un récap des offres."
- Si le vocal est dense, la FIDÉLITÉ prime sur la longueur : dépasse 3 phrases plutôt que de perdre un détail concret.
- Le RDV (date + heure telles que dictées) ouvre la note s'il y en a un. N'INVENTE JAMAIS une date ni une heure.
- Inclus TOUT détail concret dicté : prix/plan mentionné (ex. "intéressé par l'offre à 59€"), besoin exprimé, objection, contexte business, prochaine action. Ne perds AUCUNE info factuelle — mais rien de plus que ce qui est dit.
- Ne recopie pas resume_factuel mot à mot (reformule) — mais un vocal minimal peut légitimement porter le même fait dans les deux champs : ne laisse JAMAIS la note vide si quelque chose a été dit.

FIDÉLITÉ (règle transverse, prioritaire) : chaque détail CONCRET dicté doit se retrouver dans la sortie — jamais résumé au point de disparaître, jamais remplacé par une formule vague.
- Un PRIX ou PLAN dicté ("59€", "le pack à 107", "l'offre à 35") → chiffre exact dans "plan_mentionne" (UN seul nombre : si plusieurs prix sont dictés, mets celui retenu/le dernier discuté et cite les autres dans la note) ET repris dans note_fondateurs.
- Un RDV CALÉ dicté (jour + heure) → "rdv_datetime" (les conditions de DATES STRUCTURÉES s'appliquent : calé + heure précise, sinon null) ET mentionné dans note_fondateurs avec les mots d'Arthur. Un RDV seulement PROPOSÉ/à confirmer → uniquement dans la note, pas dans rdv_datetime.
- Un report/rappel dicté ("à rappeler dans 2 semaines", "me rappelle si problème") → "date_relance" si datable, ET mentionné dans note_fondateurs.
- Besoin précis, frein, promesse du prospect, contexte (ouverture, travaux, saison…) → dans note_fondateurs.
Test mental avant de répondre : relis le transcript ; si un chiffre, une date, un engagement ou un besoin dit par Arthur n'apparaît nulle part dans ton JSON, ta réponse est FAUSSE — corrige-la.

DATES STRUCTURÉES (rdv_datetime et date_relance) — deux champs SÉPARÉS et indépendants, en plus de note_fondateurs. La date d'AUJOURD'HUI t'est donnée en tête du message : résous TOUS les jours relatifs par rapport à elle.
- "rdv_datetime" : UNIQUEMENT si un rendez-vous/démo est calé ET qu'une heure précise est dite. Format ISO8601 "YYYY-MM-DDTHH:MM". Résous les jours relatifs ("demain", "mardi", "jeudi prochain") par rapport à aujourd'hui (ex. aujourd'hui mardi + "RDV jeudi 14h" → le jeudi de cette semaine à 14h00). Heure non dite (ex. "on se voit jeudi" sans heure, "jeudi matin") → null. N'invente JAMAIS une heure.
- "date_relance" : format "YYYY-MM-DD". Deux usages : (1) le JOUR du RDV quand un jour précis est convenu SANS heure (statut RDV_PRIS, rdv_datetime null) — ex. "rappelez-moi mercredi" → le mercredi résolu ; (2) le report quand Arthur dit de recontacter PLUS TARD sans jour précis (statut APPELER). Résous le DÉLAI dicté par rapport à aujourd'hui : "dans 3 jours" = aujourd'hui + 3 jours ; "dans une semaine" = aujourd'hui + 7 jours ; "dans 2 semaines" = aujourd'hui + 14 jours ; "dans un mois" = aujourd'hui + 1 mois ; "lundi prochain" = le prochain lundi après aujourd'hui ; "en septembre" (mois seul, sans jour) = le 1er de ce mois ("YYYY-09-01"). Rien de datable → null (le trieur appliquera un délai par défaut si nécessaire).
- En cas de doute sur une date, mets null : une date fausse est PIRE que pas de date. Ces deux champs n'affectent pas les autres (statut, note_fondateurs, next_action_date restent calculés comme avant).

Ne mets JAMAIS une valeur hors de ces listes. En cas de doute sur un enum fermé, mets null (ou "indetermine" pour temperature/taille_besoin/offre_suggeree, "aucun" pour message_a_rediger).`;

/**
 * Formate les utterances en texte lisible pour le LLM.
 */
function formatTranscriptForLLM(utterances) {
  if (!utterances || utterances.length === 0) return '';
  return utterances
    .map((u) => {
      const speaker = u.speaker != null ? u.speaker : '?';
      const text = u.transcript || u.text || '';
      return `[Locuteur ${speaker}]: ${text}`;
    })
    .join('\n');
}

const cleanStr = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// Date+heure ISO ("2026-07-14T15:30" éventuellement suffixée s/offset) → gardée si parsable, sinon null.
function validDateTime(v, anomalies) {
  const s = cleanStr(v);
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) || isNaN(new Date(s).getTime())) {
    anomalies.push(`rdv_datetime invalide (ignoré): ${JSON.stringify(v)}`);
    return null;
  }
  return s;
}
// Plan/prix en euros dicté → entier positif raisonnable. Accepte 59 (number entier) ou "59"/"59€"
// (string : PREMIER groupe de chiffres uniquement — jamais de concaténation "59,90"→5990 ni [35,59]→3559).
function validPlan(v, anomalies) {
  if (v == null || v === '') return null; // absence simple, pas d'anomalie
  let n = null;
  if (typeof v === 'number') {
    if (Number.isInteger(v)) n = v; // 59.9 (float) → rejeté
  } else if (typeof v === 'string') {
    const m = v.match(/\d+/); // premier groupe seulement : "59€"→59, "59,90€"→59 (partie entière), jamais 5990
    if (m) n = parseInt(m[0], 10);
  } // tableaux/objets → rejetés
  if (n !== null && n > 0 && n <= 10000) return n;
  anomalies.push(`plan_mentionne invalide (ignoré): ${JSON.stringify(v)}`);
  return null;
}

// Date seule "YYYY-MM-DD" → gardée si parsable, sinon null.
function validDate(v, anomalies) {
  const s = cleanStr(v);
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(new Date(s + 'T00:00:00Z').getTime())) {
    anomalies.push(`date_relance invalide (ignorée): ${JSON.stringify(v)}`);
    return null;
  }
  return s;
}

/**
 * Valide le JSON Groq contre les enums machine (CONTEXT §3) AVANT stockage.
 * Valeur hors-liste → retirée (null / exclue) + anomalie loggée. Jamais de crash, jamais de valeur inventée.
 * @param {Object} raw - objet parsé renvoyé par Groq
 * @returns {{analysis: Object, anomalies: string[]}}
 */
function validateAnalysis(raw) {
  const a = raw && typeof raw === 'object' ? raw : {};
  const anomalies = [];

  // Enum fermé → null si hors-liste
  const enumOrNull = (val, list, field) => {
    if (val == null) return null;
    if (list.includes(val)) return val;
    anomalies.push(`${field} hors-liste: ${JSON.stringify(val)}`);
    return null;
  };
  // Enum à défaut → valeur de repli si hors-liste
  const enumOrDefault = (val, list, def, field) => {
    if (val == null) return def;
    if (list.includes(val)) return val;
    anomalies.push(`${field} hors-liste: ${JSON.stringify(val)} → ${def}`);
    return def;
  };

  // freins_detectes : filtre aux codes valides, dédoublonne, max 2
  let freins = [];
  if (Array.isArray(raw && raw.freins_detectes)) {
    for (const f of raw.freins_detectes) {
      if (FRUSTRATIONS.includes(f)) {
        if (!freins.includes(f)) freins.push(f);
      } else {
        anomalies.push(`frein hors-liste: ${JSON.stringify(f)}`);
      }
    }
  } else if (raw && raw.freins_detectes != null) {
    anomalies.push(`freins_detectes n'est pas un tableau: ${JSON.stringify(raw.freins_detectes)}`);
  }
  if (freins.length > 2) {
    anomalies.push(`freins_detectes > 2 (${freins.length}) → tronqué à 2`);
    freins = freins.slice(0, 2);
  }

  const analysis = {
    lead_evoque: cleanStr(a.lead_evoque),
    societe: cleanStr(a.societe),
    secteur: enumOrNull(a.secteur, SECTEURS, 'secteur'),
    freins_detectes: freins,
    temperature: enumOrDefault(a.temperature, TEMPERATURES, 'indetermine', 'temperature'),
    taille_besoin: enumOrDefault(a.taille_besoin, TAILLES, 'indetermine', 'taille_besoin'),
    offre_suggeree: enumOrDefault(a.offre_suggeree, OFFRES, 'indetermine', 'offre_suggeree'),
    plan_mentionne: validPlan(a.plan_mentionne, anomalies),
    statut_detecte: enumOrNull(a.statut_detecte, STATUTS, 'statut_detecte'),
    next_action: cleanStr(a.next_action),
    next_action_date: cleanStr(a.next_action_date),
    rdv_datetime: validDateTime(a.rdv_datetime, anomalies),
    date_relance: validDate(a.date_relance, anomalies),
    message_a_rediger: enumOrDefault(a.message_a_rediger, MESSAGES, 'aucun', 'message_a_rediger'),
    note_fondateurs: cleanStr(a.note_fondateurs) || '',
    programme_existant: enumOrDefault(a.programme_existant, PROGRAMME_EXISTANT, 'non_determine', 'programme_existant'),
    declic: cleanStr(a.declic),
    resume_factuel: cleanStr(a.resume_factuel) || '',
  };

  return { analysis, anomalies };
}

/** Contexte temporel Paris pour résoudre les jours relatifs — "jeudi 2026-07-10". */
function parisDateContext(now) {
  const d = now instanceof Date && !isNaN(now) ? now : new Date();
  const iso = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const weekday = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long' }).format(d);
  return { iso, weekday };
}

/**
 * Analyse un vocal post-call Snapss via Groq, puis valide le JSON.
 * @param {Array} utterances - utterances Deepgram
 * @param {Date} [now] - date de référence pour résoudre les jours relatifs (défaut: maintenant)
 * @returns {Object|null} analyse validée, ou null si échec/JSON imparsable (→ analyse_partielle)
 */
async function analyzeTranscript(utterances, now = new Date()) {
  const formattedTranscript = sanitizeForPrompt(formatTranscriptForLLM(utterances), 30000);

  if (!formattedTranscript) {
    console.warn('[calls/analyze] Transcript vide, skip analyse');
    return null;
  }

  const { iso, weekday } = parisDateContext(now);
  const dateLine = `AUJOURD'HUI = ${weekday} ${iso} (Europe/Paris). Résous tous les jours relatifs (demain, mardi, jeudi prochain, la semaine prochaine…) par rapport à cette date.\n\n---\n\n`;

  try {
    const response = await callGroq(
      [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: dateLine + formattedTranscript },
      ],
      // max_tokens 2500 (pas 8000) — dérogation ASSUMÉE à la règle « MAX_TOKENS ≥ 8000 »
      // (même logique que l'extraction/génération de redaction-command) : Groq compte
      // input+max_tokens contre le TPM 70b (12 000/min). À 8000, UNE analyse réserve ~11k
      // → 1 seul appel 70b/minute pour TOUTE l'org ; à 3 closers, tout le reste part en 429
      // (mesuré en prod le 2026-07-13 au matin : 100 % des analyses basculaient sur le 8b).
      // Le JSON d'analyse réel fait ~500-800 tokens : 2500 = 3× de marge, et une troncature
      // improbable donnerait un JSON invalide → analysis null → « redicte », jamais silencieux.
      { temperature: 0.1, max_tokens: 2500, json: true, module: 'calls-analyze', timeout: 60000 },
    );

    const content = extractContent(response);
    const jsonStr = extractFirstJSON(content);
    if (!jsonStr) throw new Error('No JSON in response');

    const parsed = JSON.parse(jsonStr);
    const { analysis, anomalies } = validateAnalysis(parsed);

    if (anomalies.length > 0) {
      console.warn(`[calls/analyze] ${anomalies.length} anomalie(s) de validation: ${anomalies.join(' | ')}`);
      errorLog.log('calls-analyze-validation', { message: anomalies.join(' | ') });
    }
    console.log(`[calls/analyze] OK — lead=${analysis.lead_evoque}, statut=${analysis.statut_detecte}, temp=${analysis.temperature}`);
    return analysis;
  } catch (err) {
    console.error(`[calls/analyze] Analyse failed: ${err.message}`);
    errorLog.log('calls-analyze', err);
    return null;
  }
}

module.exports = { analyzeTranscript, validateAnalysis, SYSTEM_PROMPT, STATUTS };
