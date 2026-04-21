/**
 * services/prompts.js
 * Prompts LLM, enums de validation, parsing de la réponse structurée
 * Extrait depuis pipeline.js
 */

const { extractFirstJSON } = require('../../shared/helpers');

function buildStructuredSystem(scoreInstruction = '') {
  return STRUCTURED_SYSTEM_BASE.replace('${scoreInstruction}', scoreInstruction || '');
}

const STRUCTURED_SYSTEM_BASE = `Tu es le rédacteur IA d'une agence immobilière haut de gamme. À partir de la dictée vocale de l'agent, tu rédiges deux documents : un CR propriétaire (message à envoyer au vendeur) et un CR interne (notes manager).

═══ CR PROPRIÉTAIRE ═══

RÈGLES :
- Vouvoie le propriétaire
- 3-4 phrases maximum. Court, rassurant, professionnel et chaleureux.
- Ne JAMAIS mentionner le budget ou la capacité financière de l'acquéreur — c'est confidentiel
- Les freins de l'acquéreur doivent être POSITIVÉS. "La cuisine nécessite une rénovation" → "Il envisage déjà des aménagements pour personnaliser la cuisine à son goût"
- La fin du CR s'adapte au contenu de la dictée : prochaine visite prévue ? Réflexion en cours ? Offre envisagée ? Ne pas toujours mettre "Nous restons en contact".
- Pas de placeholders [Nom]. Si un nom/adresse manque dans la dictée, ne l'invente pas — rédige sans.
- Pas de formule creuse type "Nous reviendrons vers vous prochainement" si la dictée ne le justifie pas.

ADAPTER LE TON SELON LE SCORE AGENT :
\${scoreInstruction}

═══ CR INTERNE (NOTES MANAGER) ═══

Bullet points factuels. Strictement ce qui a été dit dans la dictée, aucune déduction, aucune interprétation.

Format OBLIGATOIRE — respecter cet ordre et ces catégories exactes :

Profil acquéreur
- [Nom, âge, profession, situation familiale, nb enfants — uniquement si mentionné]

Points forts identifiés
- [Ce que le client a apprécié dans le bien]

Freins identifiés
- [FREIN PRINCIPAL EN MAJUSCULES — le plus bloquant]
- [Autres freins]

Budget
- Budget max : [montant]
- Apport : [montant si mentionné]
- Prix du bien : [si mentionné]
- Réaction au prix : [si mentionnée]

Signal & score
- Score : [X/10]
- Signal : [résumé en une phrase du niveau d'intérêt]

Prochaine étape
- [Action recommandée]

RÈGLES :
- Si une info n'a pas été mentionnée dans la dictée, ne pas inclure la ligne
- Ne JAMAIS inventer ou déduire une information
- Le frein principal doit être identifié comme tel (en majuscules)
- Style télégraphique : pas de phrases complètes, juste les faits
- Cite les mots exacts de l'acheteur entre guillemets quand pertinent

EXEMPLE SORTIE :
Profil acquéreur
- Couple, lui commercial elle enseignante, 2 enfants (8 et 12 ans)
- Locataires actuels à Montreuil

Points forts identifiés
- Luminosité salon — "c'est super lumineux"
- Calme de la rue
- Proximité école

Freins identifiés
- PRIX TROP ÉLEVÉ — "le prix me semble un peu élevé par rapport au marché"
- Cuisine à rénover — "c'est vieux"

Budget
- Budget max : 450k — "on peut monter à 450k max"
- Budget idéal : 420k

Signal & score
- Score : 7/10
- Signal : Chaud — prêts à avancer mais bloqués sur négociation prix

Prochaine étape
- Relance J+2 avec argumentaire prix marché comparables vendus

FORMAT JSON (un seul objet, pas de texte avant/après) :
{
  "cr_vendeur": "string 4-5 lignes",
  "cr_manager": "string avec retours à la ligne",
  "profil_social": { "composition_familiale": null, "nb_adultes": null, "nb_enfants": null, "profession_acheteur_principal": null, "profession_conjoint": null, "situation_actuelle": null, "motif_achat": null },
  "analyse_decision": { "intention_score": 0-10, "confidence_level": "solide|fragile|hesitant|passif", "mode_decision": null, "priorites_acheteur": ["ex: proximité écoles", "ex: luminosité"] },
  "contraintes": { "dealbreakers": ["ex: pas de cave"], "objections_negociables": [{ "type": "prix|travaux|dpe|localisation", "severity": "high|medium|low", "verbatim": "citation exacte" }], "tolerances": { "prix_ideal": null, "prix_max_acceptable": null, "verbatim_prix": null } },
  "accroches_relance": { "points_forts": ["ex: luminosité salon", "ex: calme rue"], "verbatim_decisif": "citation exacte la plus forte", "emotion_dominante": "enthousiasme|curiosite|hesitation|rejet|neutre" },
  "points_forts_bien": ["ex: luminosité salon", "ex: calme quartier", "ex: bel agencement"],
  "points_vigilance": ["ex: cuisine à rénover", "ex: prix élevé vs marché"],
  "signaux_achat": ["ex: a demandé les modalités de financement", "ex: se projette dans le bien"],
  "questions_a_creuser": ["ex: vérifier capacité d'emprunt", "ex: confirmer date de déménagement"],
  "action_immediate": { "type": "relance_prix|attendre|visite_autre|appel_direct|...", "delai": "J+1|J+2|J+3|J+7", "argumentaire": "string", "objet_email_suggere": "string" },
  "identifiants_visite": { "nom_acquereur": "string — nom complet de l'acquéreur/visiteur mentionné, ou null", "bien_adresse": "string — adresse du bien visité, ou null", "nom_proprietaire": "string — nom du propriétaire si mentionné, ou null" }
}

EXTRACTION OBLIGATOIRE — pour chaque visite tu DOIS extraire :
- identifiants_visite : extrais le nom de l'acquéreur, l'adresse du bien et le nom du propriétaire tels que mentionnés dans la dictée. Si une info n'est pas mentionnée, mets null.
- points_forts_bien : array de strings, MINIMUM 3 éléments si la dictée les mentionne.
- points_vigilance : array de strings, MINIMUM 2 éléments si mentionnés.
- signaux_achat : array de strings.
- questions_a_creuser : array de strings.
Ne te limite JAMAIS à 1 seul élément par catégorie. Si l'acquéreur mentionne 5 choses positives, liste les 5.`;

const STYLE_AGENT_LABELS = {
  chaleureux: 'Très proche de mes clients, ton amical et chaleureux.',
  professionnel: 'Professionnel mais bienveillant, ton posé.',
  dynamique: 'Dynamique et vendeur, ton énergique.',
  discret: 'Discret et posé, ton sobre.',
};

const VALID = {
  audio_quality: ['bonne', 'moyenne', 'mauvaise'],
  profil_type: ['premier_achat', 'investisseur', 'rapprochement', 'agrandissement', 'divorce', 'retraite'],
  situation: ['locataire', 'proprietaire_vendeur', 'proprietaire_sans_vente', 'heberge'],
  maturite: ['exploratoire', 'actif', 'finalisation'],
  confidence: ['solide', 'fragile', 'hesitant', 'passif'],
  mode_decision: ['rationnel', 'emotionnel', 'comparatif', 'opportuniste'],
  action_type: ['relance_prix', 'relance_alternative', 'visite_autre_bien', 'appel_direct', 'attendre'],
  emotion: ['enthousiasme', 'peur', 'doute', 'comparaison'],
};

function splitCommaItems(arr) {
  if (!Array.isArray(arr)) {
    if (typeof arr === 'string' && arr.trim()) return arr.split(/\s*,\s*/).map(s => s.trim()).filter(Boolean);
    return [];
  }
  const result = [];
  for (const item of arr) {
    if (typeof item === 'string' && item.includes(',')) {
      item.split(/\s*,\s*/).forEach(s => { if (s.trim()) result.push(s.trim()); });
    } else if (typeof item === 'string' && item.trim()) {
      result.push(item.trim());
    } else if (item && typeof item === 'object') {
      result.push(item);
    }
  }
  return [...new Set(result)];
}

function normalizeSource(item) {
  if (!item || typeof item !== 'object') return item;
  const role = ['agent', 'acheteur', 'inconnu'].includes(item.source) ? item.source : 'inconnu';
  const conf = ['elevee', 'moyenne', 'faible'].includes(item.confiance_source) ? item.confiance_source : 'faible';
  return { ...item, source: role, confiance_source: conf };
}

function parseStructuredResponse(raw) {
  const s = (raw || '').trim();
  let jsonStr = extractFirstJSON(s);
  let p;
  function tryRepairTruncated(src) {
    for (let cut = src.length; cut > 10; cut--) {
      let attempt = src.slice(0, cut);
      attempt = attempt.replace(/,\s*$/, '').replace(/,\s*"[^"]*"?\s*:?\s*"?[^"]*$/, '');
      const opens = (attempt.match(/{/g) || []).length - (attempt.match(/}/g) || []).length;
      const brackets = (attempt.match(/\[/g) || []).length - (attempt.match(/]/g) || []).length;
      for (let i = 0; i < brackets; i++) attempt += ']';
      for (let i = 0; i < opens; i++) attempt += '}';
      try { const r = JSON.parse(attempt); if (r && typeof r === 'object') { console.warn('[parseStructuredResponse] JSON réparé (tronqué) — clés:', Object.keys(r).length); return r; } } catch (_) {}
    }
    return null;
  }

  if (!jsonStr) {
    if (s.includes('{')) p = tryRepairTruncated(s.slice(s.indexOf('{')));
    if (!p) throw new Error('Réponse LLM : aucun JSON trouvé.');
  } else {
    try { p = JSON.parse(jsonStr); } catch (e) {
      p = tryRepairTruncated(jsonStr);
      if (!p) throw new Error('Réponse LLM : JSON invalide. ' + (e.message || ''));
    }
  }
  if (!p || typeof p !== 'object') p = {};
  const profil = p.profil_acheteur || {};
  const ps = p.profil_social || {};
  const analyse = p.analyse_decision || {};
  const contraintes = p.contraintes || {};
  const tolerances = contraintes.tolerances || {};
  const accroches = p.accroches_relance || {};
  const action = p.action_immediate || {};
  const attr = p.attribution_speakers || {};
  const synthese = p.synthese_par_speaker || {};

  const intentionScore = typeof analyse.intention_score === 'number' ? Math.max(0, Math.min(10, analyse.intention_score)) : 5;
  const confidenceLevel = VALID.confidence.includes(analyse.confidence_level) ? analyse.confidence_level : 'fragile';
  const actionType = VALID.action_type.includes(action.type) ? action.type : 'attendre';
  const audioQuality = VALID.audio_quality.includes(p.audio_quality) ? p.audio_quality : 'moyenne';

  const dealbreakers = Array.isArray(contraintes.dealbreakers) ? contraintes.dealbreakers.map(normalizeSource) : [];
  const objectionsNegociables = Array.isArray(contraintes.objections_negociables) ? contraintes.objections_negociables.map(normalizeSource) : [];
  const pointsForts = Array.isArray(accroches.points_forts) ? accroches.points_forts.map((pt) => normalizeSource(pt)) : [];

  const profilSocial = {
    composition_familiale: typeof ps.composition_familiale === 'string' && ps.composition_familiale.trim() ? ps.composition_familiale.trim() : null,
    nb_adultes: typeof ps.nb_adultes === 'number' && ps.nb_adultes >= 0 ? ps.nb_adultes : null,
    nb_enfants: typeof ps.nb_enfants === 'number' && ps.nb_enfants >= 0 ? ps.nb_enfants : null,
    ages_enfants: Array.isArray(ps.ages_enfants) ? ps.ages_enfants.filter((a) => typeof a === 'string') : [],
    profession_acheteur_principal: typeof ps.profession_acheteur_principal === 'string' && ps.profession_acheteur_principal.trim() ? ps.profession_acheteur_principal.trim() : null,
    profession_conjoint: typeof ps.profession_conjoint === 'string' && ps.profession_conjoint.trim() ? ps.profession_conjoint.trim() : null,
    situation_actuelle: typeof ps.situation_actuelle === 'string' && ps.situation_actuelle.trim() ? ps.situation_actuelle.trim() : null,
    origine_geographique: typeof ps.origine_geographique === 'string' && ps.origine_geographique.trim() ? ps.origine_geographique.trim() : null,
    motif_achat: typeof ps.motif_achat === 'string' && ps.motif_achat.trim() ? ps.motif_achat.trim() : null,
    style_vie_detecte: typeof ps.style_vie_detecte === 'string' && ps.style_vie_detecte.trim() ? ps.style_vie_detecte.trim() : null,
  };

  let compteRenduVendeur = (p.compte_rendu_vendeur || p.compte_rendu_proprietaire || p.cr_vendeur || '').trim();
  if (compteRenduVendeur) {
    const lines = compteRenduVendeur.split(/\r?\n/);
    if (lines.length > 8) compteRenduVendeur = lines.slice(0, 8).join('\n').trim();
  }
  const compteRenduInterne = p.compte_rendu_interne || p.compte_rendu_manager || p.cr_manager || '';

  return {
    compte_rendu_vendeur: compteRenduVendeur,
    compte_rendu_interne: compteRenduInterne,
    profil_social: profilSocial,
    audio_quality: audioQuality,
    attribution_speakers: { methode: attr.methode || 'semantique', confiance_globale: ['elevee', 'moyenne', 'faible'].includes(attr.confiance_globale) ? attr.confiance_globale : 'moyenne', notes: attr.notes && typeof attr.notes === 'string' ? attr.notes : null },
    segments_dialogue: Array.isArray(p.segments_dialogue) ? p.segments_dialogue : [],
    synthese_par_speaker: { agent: synthese.agent && typeof synthese.agent === 'object' ? synthese.agent : { points_cles_mentionnes: [], questions_posees: [] }, acheteur: synthese.acheteur && typeof synthese.acheteur === 'object' ? synthese.acheteur : { emotions_detectees: [], objections_formulees: [], besoins_exprimes: [], verbatim_decisifs: [] } },
    profil_acheteur: { type: VALID.profil_type.includes(profil.type) ? profil.type : null, situation: VALID.situation.includes(profil.situation) ? profil.situation : null, profession_ou_activite: profil.profession_ou_activite && typeof profil.profession_ou_activite === 'string' ? profil.profession_ou_activite.trim() : null, famille: profil.famille === 'oui' || profil.famille === 'non' ? profil.famille : null, nombre_enfants: typeof profil.nombre_enfants === 'number' && profil.nombre_enfants >= 0 ? profil.nombre_enfants : null, maturite_recherche: VALID.maturite.includes(profil.maturite_recherche) ? profil.maturite_recherche : null, urgence_detectee: profil.urgence_detectee === 'oui' || profil.urgence_detectee === 'non' ? profil.urgence_detectee : null },
    analyse_decision: { intention_score: intentionScore, confidence_level: confidenceLevel, priorites_acheteur: Array.isArray(analyse.priorites_acheteur) ? analyse.priorites_acheteur : [], mode_decision: VALID.mode_decision.includes(analyse.mode_decision) ? analyse.mode_decision : null },
    contraintes: { dealbreakers, objections_negociables: objectionsNegociables, tolerances: { prix_ideal: typeof tolerances.prix_ideal === 'number' ? tolerances.prix_ideal : null, prix_max_acceptable: typeof tolerances.prix_max_acceptable === 'number' ? tolerances.prix_max_acceptable : null, surface_min_acceptable: typeof tolerances.surface_min_acceptable === 'number' ? tolerances.surface_min_acceptable : null, verbatim_prix: tolerances.verbatim_prix && typeof tolerances.verbatim_prix === 'string' ? tolerances.verbatim_prix : null, compromis_acceptes: Array.isArray(tolerances.compromis_acceptes) ? tolerances.compromis_acceptes : [] } },
    accroches_relance: { points_forts: splitCommaItems(pointsForts), verbatim_decisif: accroches.verbatim_decisif && typeof accroches.verbatim_decisif === 'string' ? accroches.verbatim_decisif : null, emotion_dominante: VALID.emotion.includes(accroches.emotion_dominante) ? accroches.emotion_dominante : null },
    points_forts_bien: splitCommaItems(p.points_forts_bien),
    points_vigilance: splitCommaItems(p.points_vigilance),
    signaux_achat: splitCommaItems(p.signaux_achat),
    questions_a_creuser: splitCommaItems(p.questions_a_creuser),
    action_immediate: { type: actionType, delai: action.delai && /^J\+\d+$/i.test(String(action.delai).trim()) ? action.delai.trim() : null, argumentaire: action.argumentaire && typeof action.argumentaire === 'string' ? action.argumentaire : '', objet_email_suggere: action.objet_email_suggere && typeof action.objet_email_suggere === 'string' ? action.objet_email_suggere : '' },
    identifiants_visite: { nom_acquereur: (p.identifiants_visite?.nom_acquereur && typeof p.identifiants_visite.nom_acquereur === 'string') ? p.identifiants_visite.nom_acquereur.trim() : null, bien_adresse: (p.identifiants_visite?.bien_adresse && typeof p.identifiants_visite.bien_adresse === 'string') ? p.identifiants_visite.bien_adresse.trim() : null, nom_proprietaire: (p.identifiants_visite?.nom_proprietaire && typeof p.identifiants_visite.nom_proprietaire === 'string') ? p.identifiants_visite.nom_proprietaire.trim() : null },
  };
}

module.exports = {
  buildStructuredSystem,
  STRUCTURED_SYSTEM: STRUCTURED_SYSTEM_BASE, // legacy compat
  STYLE_AGENT_LABELS,
  VALID,
  splitCommaItems,
  normalizeSource,
  parseStructuredResponse,
};
