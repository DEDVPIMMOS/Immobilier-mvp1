/**
 * snapss/retouche.js — Retouche de brouillon = PASSE DE RÉÉCRITURE (décision Arthur 2026-07-16).
 *
 * Avant : chaque retouche RÉGÉNÉRAIT le brouillon via la template recap — dont les exemples
 * tutoyés/structurés écrasaient l'instruction (bug reproduit : "Vouvoie" → 17 "tu", 0 "vous").
 * Maintenant : on envoie au modèle le TEXTE DÉJÀ GÉNÉRÉ + l'instruction brute, SANS template,
 * SANS exemples, SANS exigencesRecap. Sa seule mission : appliquer l'instruction sur ce texte.
 * Les retouches successives s'enchaînent sur le DERNIER texte, jamais de retour à la template.
 * → marche pour N'IMPORTE QUELLE instruction sans code dédié (vouvoie, plus court, enlève l'app,
 *   présente les deux offres, change le ton, explique juste le fonctionnement…).
 *
 * GARDE-FOUS EN SORTIE (pas dans le prompt) :
 *  - Vérificateur de prix BLOQUANT : aucun montant € hors catalogue (paliers + setup app).
 *    1 retry avec avertissement, puis REFUS (mieux vaut pas de message qu'un prix inventé).
 *  - Filet anti-tirets-longs (même filet que la génération).
 *  - Signature : si le texte d'origine se terminait par la signature et que l'instruction ne
 *    parle pas de signature, elle est réimposée.
 *  - JAMAIS de repli 8b (opts.no8b) : un 8b applique mal les instructions — on préfère échouer
 *    proprement et garder le brouillon précédent.
 */

'use strict';

const { callGroq, extractContent } = require('../../shared/groq-client');
const { sanitizeForPrompt } = require('../../shared/helpers');
const catalog = require('../../data/snapss-catalog');

// Montants € autorisés : TOUS les montants € présents dans le catalogue — les DEUX prix de
// chaque palier (mensuel 35/59/107/599 ET annuel 29/49/89/499, ils coexistent), setup app,
// cartes supplémentaires 0,55-0,75 €, notifs supplémentaires 50-390 €… + 0 (essai gratuit).
// Source = le catalogue entier (jamais en dur) → suit toute évolution de pricing, et un fait
// produit VRAI ("précise le prix des cartes supplémentaires") n'est jamais bloqué à tort.
let _prixAutorisesCache = null;
function prixAutorises() {
  if (_prixAutorisesCache) return _prixAutorisesCache;
  const montants = montantsEuros(JSON.stringify(catalog)); // montants écrits "X €" dans les textes
  const mensuels = Object.values(catalog.paliers || {}).map((p) => Number(p.prix)).filter(Number.isFinite);
  const annuels = Object.values(catalog.paliers || {}).map((p) => Number(p.prixAnnuel)).filter(Number.isFinite);
  const setup = Number(catalog.appOption && catalog.appOption.setup); // nombre nu dans le catalogue
  _prixAutorisesCache = new Set([0, ...mensuels, ...annuels, ...(Number.isFinite(setup) ? [setup] : []), ...montants]);
  return _prixAutorisesCache;
}

/**
 * Tous les montants € cités dans un texte ("59 €", "59€", "300 euros", "59 €/mois").
 * @returns {number[]} montants (dédupliqués)
 */
function montantsEuros(texte) {
  const out = new Set();
  const re = /(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:€|euros?\b)/gi;
  let m;
  while ((m = re.exec(String(texte || ''))) !== null) out.add(Number(m[1].replace(',', '.')));
  return [...out];
}

/**
 * Vérificateur BLOQUANT : tout montant € doit appartenir au catalogue.
 * @returns {{ok:boolean, horsCatalogue:number[]}}
 */
function verifierPrix(texte) {
  const autorises = prixAutorises();
  const horsCatalogue = montantsEuros(texte).filter((n) => !autorises.has(n));
  return { ok: horsCatalogue.length === 0, horsCatalogue };
}

/** Même filet que redaction.js : aucun tiret long ne sort, même si le LLM ignore la consigne. */
function retirerTiretsLongs(texte) {
  return String(texte || '').replace(/\s*—\s*/g, ', ').replace(/—/g, '-');
}

function buildSystemReecriture(closerName) {
  return `Tu es un éditeur de texte. On te donne un brouillon de message WhatsApp destiné à un prospect, écrit au nom de ${closerName} (commercial chez Snapss), et une instruction de modification donnée par ${closerName}.

Ta seule mission : appliquer l'instruction À LA LETTRE sur ce texte, et rien d'autre.
- Ce que l'instruction ne demande pas de changer reste tel quel (contenu, prix, chiffres, ton, structure).
- Si l'instruction demande de RETIRER ou de ne plus mentionner quelque chose, ce contenu disparaît entièrement, sans trace ni reformulation.
- Si l'instruction demande de réécrire, restructurer ou changer le format du message, tu es libre de le faire complètement.
- N'invente AUCUN prix, chiffre ou fait qui ne soit ni dans le texte ni dans l'instruction.
- N'ajoute pas l'application mobile ou ses fonctionnalités si elles ne sont ni dans le texte ni demandées par l'instruction.
- L'application mobile forme UN BLOC INDISSOCIABLE : l'app/appli, la "vitrine digitale", les notifications géolocalisées, les campagnes marketing in-app et son prix de mise en place. Si l'instruction demande de retirer ou de ne plus mentionner l'app, TOUT ce bloc disparaît d'un coup, y compris reformulé.
- N'utilise jamais le caractère — (tiret long).
- Sauf instruction contraire, la dernière ligne reste la signature "${closerName}" seule.

Réponds UNIQUEMENT avec le texte modifié, sans commentaire, sans guillemets autour, sans préambule.`;
}

/**
 * Applique une instruction de retouche sur un brouillon existant (passe de réécriture).
 * 70b/Together uniquement (no8b). Vérifie les prix en sortie (1 retry, puis refus).
 * Ne lève jamais. @returns {Promise<{ok:boolean, texte:?string, raison:?string}>}
 */
async function reecrireBrouillon(texteActuel, instruction, closerName) {
  const base = String(texteActuel || '').trim();
  const instr = String(instruction || '').trim();
  const nom = String(closerName || '').trim() || 'le closer';
  if (!base || !instr) return { ok: false, texte: null, raison: 'texte ou instruction vide' };

  const finitParSignature = base.split(/\n/).filter((l) => l.trim()).pop() === nom;
  const instructionSurSignature = /\b(signe|signature|nom)\b/i.test(instr);

  // Retouche "passe en annuel" : le réécrivain ne connaît pas les tarifs — on lui injecte le
  // FAIT PRODUIT exact (source catalogue), sinon il inventerait la remise. Ne s'active que si
  // l'instruction parle d'annuel/engagement (jamais spontanément).
  let instrFinale = instr;
  if (/\bannuell?e?s?\b|à l'ann[ée]e|\bengagement\b/i.test(instr)) {
    const mapping = Object.values(catalog.paliers || {})
      .filter((p) => Number.isFinite(Number(p.prixAnnuel)))
      .map((p) => `${p.prix} € sans engagement → ${p.prixAnnuel} € par mois avec engagement annuel`)
      .join(' ; ');
    if (mapping) instrFinale += `\n(Fait produit à utiliser tel quel : ${mapping}.)`;
  }

  let avertissement = '';
  for (let tentative = 1; tentative <= 2; tentative++) {
    let texte;
    try {
      const response = await callGroq(
        [
          { role: 'system', content: buildSystemReecriture(nom) },
          { role: 'user', content: sanitizeForPrompt(`INSTRUCTION DE ${nom} : ${instrFinale}${avertissement}\n\nTEXTE ACTUEL :\n${base}`, 8000) },
        ],
        // max_tokens 1500 : même dérogation assumée que la génération de brouillons (un message
        // fait ~300 tokens ; 8000 saturerait le TPM Groq). no8b : jamais de réécriture au 8b.
        { temperature: 0.4, max_tokens: 1500, module: 'snapss-retouche', no8b: true },
      );
      texte = retirerTiretsLongs(extractContent(response)).trim();
    } catch (err) {
      console.error(`[snapss/retouche] réécriture KO: ${err.message}`);
      return { ok: false, texte: null, raison: /NO8B/.test(err.message) ? 'llm_70b_indisponible' : 'llm_erreur' };
    }
    if (!texte) return { ok: false, texte: null, raison: 'sortie vide' };

    // Signature réimposée si elle a sauté (et que l'instruction ne parlait pas de signature).
    if (finitParSignature && !instructionSurSignature) {
      const lignes = texte.split(/\n/);
      const derniere = [...lignes].reverse().find((l) => l.trim());
      if (derniere && derniere.trim() !== nom) texte = `${texte}\n${nom}`;
    }

    // Vérificateur de prix BLOQUANT : hors catalogue → 1 retry avec avertissement, puis refus.
    const prix = verifierPrix(texte);
    if (prix.ok) return { ok: true, texte, raison: null };
    console.warn(`[snapss/retouche] prix hors catalogue (tentative ${tentative}): ${prix.horsCatalogue.join(', ')} €`);
    avertissement = `\nATTENTION : ta version précédente contenait ${prix.horsCatalogue.map((n) => `${n} €`).join(', ')}, qui n'existe(nt) pas dans l'offre. Ne cite AUCUN montant en euros qui ne soit pas déjà dans le texte actuel ou dans l'instruction.`;
  }
  return { ok: false, texte: null, raison: 'prix_hors_catalogue' };
}

/** Message utilisateur cohérent quand la réécriture échoue (le brouillon précédent reste valable). */
function messageEchec(raison) {
  if (raison === 'prix_hors_catalogue') {
    return '⛔ Retouche refusée : le texte réécrit citait un prix qui n\'existe pas dans l\'offre (2 tentatives). Le brouillon précédent reste valable. Reformule ta demande.';
  }
  if (raison === 'llm_70b_indisponible') {
    return '⚠️ Le modèle principal est indisponible et je ne retouche jamais avec le modèle de secours (qualité insuffisante). Réessaie dans une minute, le brouillon précédent reste valable.';
  }
  return '⚠️ La retouche a échoué. Le brouillon précédent reste valable, redis ta demande.';
}

module.exports = { reecrireBrouillon, verifierPrix, montantsEuros, retirerTiretsLongs, messageEchec };
