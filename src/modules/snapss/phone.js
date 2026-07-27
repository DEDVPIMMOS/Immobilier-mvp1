/**
 * snapss/phone.js — Normalisation des numéros de téléphone (SOURCE UNIQUE).
 *
 * Objectif produit : tout numéro AFFICHÉ dans WhatsApp doit être au format E.164
 * international (+33XXXXXXXXX) pour que WhatsApp le rende cliquable (appel / discussion).
 * Un numéro local "0665329950" n'est PAS cliquable dans WhatsApp.
 *
 * Entrées gérées (formats réels relevés dans l'API Snapss) :
 *   "0665329950"          → "+33665329950"   (national FR, défaut 33)
 *   "0033640878577"       → "+33640878577"   (préfixe international 00)
 *   "+33 6 40 87 85 77"   → "+33640878577"   (déjà international, espaces/points/tirets)
 *   "33640878577"         → "+33640878577"   (indicatif sans +)
 *   "+33640878577"        → inchangé
 *   vide / illisible      → null (l'appelant affiche un repli propre, jamais de crash)
 *
 * Utilisé par : tunnel.js (cartes de sprint), sync.js (stockage prospects.telephone →
 * la fiche assistant.js et le brief héritent du bon format SANS modifier le code de Joachim),
 * redaction-command.js (lien wa.me, via waDigits).
 */

'use strict';

const DEFAULT_CC = '33'; // leads FR par défaut (même hypothèse que le lien wa.me historique)
// BELGIQUE (Arthur 2026-07-27) : un national "04XXXXXXXX" (10 chiffres) est un MOBILE BELGE →
// +32. Les mobiles français sont 06/07, jamais 04 ; un 04 à 10 chiffres peut en théorie être
// un fixe FR du sud-est, mais le portefeuille réel ne contient QUE des 04 belges (relevé base
// 2026-07-27 : 59 leads +334… mal préfixés — friteries, Binche, Liège… — et 0 fixe FR
// confirmé) → en cas d'ambiguïté, +32 gagne (demande d'Arthur). Un indicatif EXPLICITE
// (+33…, 0033…) n'est jamais réécrit.
const BE_CC = '32';
const beMobile = (digits) => digits.length === 10 && digits.startsWith('04');

/**
 * Normalise un numéro en E.164 : "+<indicatif><numéro>", chiffres uniquement après le +.
 * @param {*} raw - numéro brut (string attendu, tout autre type toléré)
 * @returns {?string} "+33665329950" ou null si inexploitable
 */
// Indicatifs européens à 2 chiffres vus dans les leads : sert UNIQUEMENT à retirer un
// "0 national" resté collé après l'indicatif ("+33 06…", "+44 07…" — saisies back-office).
// PAS l'Italie (39) : elle CONSERVE le 0 en international (+39 06… est un fixe de Rome valide).
const CC2_TRUNK0 = ['33', '44', '32', '34', '41', '49'];

function toE164(raw) {
  if (raw === null || raw === undefined) return null;
  let str = String(raw).trim();
  if (!str) return null;
  // Champ à plusieurs numéros ("0667… / 05 53…") : on normalise le premier.
  if (str.includes('/')) str = str.split('/')[0].trim();
  const hadPlus = str.startsWith('+');
  let digits = str.replace(/\D/g, ''); // retire +, espaces, points, tirets, parenthèses
  if (!digits) return null;
  if (!hadPlus) {
    if (digits.startsWith('00')) digits = digits.slice(2);        // "0033…" → "33…"
    else if (digits.startsWith('0')) digits = (beMobile(digits) ? BE_CC : DEFAULT_CC) + digits.slice(1); // "06…" → "336…" · "04…" → "324…" (mobile belge)
    else if (digits.length === 9 && /^[67]/.test(digits)) digits = DEFAULT_CC + digits; // "658628488" = mobile FR sans le 0
    // sinon (ni +, ni 0 initial) : indicatif supposé déjà présent ("33640878577")
  } else if (digits.startsWith('0')) {
    // "+0769086265" : + suivi d'un numéro national → FR (ou mobile belge si 04, même règle).
    digits = (beMobile(digits) ? BE_CC : DEFAULT_CC) + digits.slice(1);
  }
  // "0 national" resté après l'indicatif : "+33 06 26 47 03 01" → 330626470301 (12 ch. au lieu
  // de 11). On le retire pour les indicatifs européens connus (jamais sur un numéro déjà valide).
  const cc = digits.slice(0, 2);
  if (CC2_TRUNK0.includes(cc) && digits[2] === '0' && digits.length >= 12) {
    digits = cc + digits.slice(3);
  }
  // Garde-fou E.164 : 8 à 15 chiffres. En dessous/au-dessus → numéro invalide, on renvoie null
  // (l'appelant garde le brut ou affiche un repli — jamais un faux numéro "réparé").
  if (digits.length < 8 || digits.length > 15) return null;
  return '+' + digits;
}

/**
 * Chiffres seuls pour un lien wa.me (E.164 sans le +) : "33665329950" ou null.
 * @param {*} raw
 * @returns {?string}
 */
function waDigits(raw) {
  const e = toE164(raw);
  return e ? e.slice(1) : null;
}

/**
 * Numéro AFFICHABLE : E.164 si normalisable, sinon le brut trimé (mieux que rien),
 * sinon null (l'appelant affiche son propre repli type "(pas de numéro)").
 * @param {*} raw
 * @returns {?string}
 */
function fmtTelephone(raw) {
  const e = toE164(raw);
  if (e) return e;
  const str = raw === null || raw === undefined ? '' : String(raw).trim();
  return str || null;
}

module.exports = { toE164, waDigits, fmtTelephone };
