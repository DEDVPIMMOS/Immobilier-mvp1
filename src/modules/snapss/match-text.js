/**
 * snapss/match-text.js — Normalisation agressive + comparaison tolérante de noms (2026-07-27).
 *
 * SOURCE UNIQUE de la comparaison « saisie du closer » ↔ « nom en base », partagée par
 * matching.js (CR vocal, agent) et redaction-command.js (recap/promo, cr-libre).
 *
 * Normalisation : minuscules · accents supprimés · apostrophes (droites ET courbes), tirets,
 * points, virgules → séparateurs · « & » ≡ « and » ≡ « et » (connecteurs supprimés, comme les
 * mots vides le/la/les/de/du/des/l'/d'/chez) · espaces multiples réduits. La comparaison est
 * INSENSIBLE À L'ORDRE des mots.
 *
 * Niveaux renvoyés par compareNames, du plus fort au plus faible :
 *  - 'exact'    : mêmes mots significatifs, ordre libre ("Food & Shop" ≡ "Food and Shop" ≡
 *                 "food shop"), ou même forme compacte ("UNICARouen" ≡ "Unica Rouen")
 *  - 'subset'   : tous les mots SAISIS présents tels quels dans le nom (nom partiel dicté),
 *                 ou saisie compacte incluse dans le nom (≥ 4 caractères des deux côtés)
 *  - 'fuzzy'    : COUVERTURE COMPLÈTE avec faute(s) de frappe (Levenshtein : 1 faute pour les
 *                 mots ≤ 4 lettres, 2 au-delà), ou faute globale — « approximatif »
 *  - 'superset' : tous les mots du NOM présents dans la saisie (dictée bavarde autour d'un nom
 *                 court). Plus faible que 'fuzzy' : un nom court ne doit pas voler la priorité
 *                 à un match complet à une faute près (cas réel « 3D Suana Club » vs « Club »)
 *  - 'partial'  : recouvrement partiel ≥ 60 % des mots saisis — « approximatif »
 *  - null       : pas de correspondance
 */

'use strict';

// Mots vides + connecteurs. « & » disparaît à la normalisation (non-alphanumérique) ;
// « and »/« et » sont retirés ici → "Food & Shop" ≡ "Food and Shop" ≡ "Food Shop".
const STOPWORDS = new Set(['le', 'la', 'les', 'de', 'du', 'des', 'l', 'd', 'chez', 'et', 'and']);

/** Minuscules, sans accents (apostrophes courbes comprises), alphanumérique espacé. */
function baseNormalize(s) {
  return (s == null ? '' : String(s))
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Tokens significatifs (mots vides retirés). Nom composé UNIQUEMENT de mots vides → tokens bruts. */
function tokensOf(s) {
  const all = baseNormalize(s).split(' ').filter(Boolean);
  const sig = all.filter((t) => !STOPWORDS.has(t));
  return sig.length ? sig : all;
}

/** Forme compacte sans mots vides ("Food & Shop" → "foodshop"). */
function squashFold(s) {
  return tokensOf(s).join('');
}

/** Distance de Levenshtein (chaînes courtes uniquement). */
function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Deux mots sont-ils « proches » ? Égalité stricte, ou Levenshtein sous tolérance :
 * 1 faute pour les mots ≤ 4 lettres, 2 pour les mots plus longs. Les mots de 1-2 lettres
 * exigent l'égalité stricte (une « faute » sur 2 lettres matcherait la moitié de la base).
 */
function tokenClose(a, b) {
  if (a === b) return true;
  if (a.length < 3 || b.length < 3) return false;
  const tol = Math.max(a.length, b.length) <= 4 ? 1 : 2;
  if (Math.abs(a.length - b.length) > tol) return false;
  return levenshtein(a, b) <= tol;
}

function sameMultiset(a, b) {
  if (a.length !== b.length) return false;
  const sa = a.slice().sort();
  const sb = b.slice().sort();
  return sa.every((t, i) => t === sb[i]);
}

/** Tous les tokens de x ont un égal STRICT dans y (ordre libre). */
function allTokensIn(x, y) {
  return x.every((t) => y.includes(t));
}

/**
 * Compare une saisie à un nom en base.
 * @returns {'exact'|'subset'|'fuzzy'|'superset'|'partial'|null}
 * 'exact'/'subset'/'superset' reposent sur des mots exacts (le flux appelant confirme quand il
 * doit) ; 'fuzzy'/'partial' sont TOUJOURS approximatifs → à proposer au closer, jamais silencieux.
 */
function compareNames(saisie, base) {
  const ta = tokensOf(saisie);
  const tb = tokensOf(base);
  if (!ta.length || !tb.length) return null;
  const asq = ta.join('');
  const bsq = tb.join('');
  // exact : forme compacte identique (noms collés) ou mêmes mots dans un ordre quelconque
  if (asq === bsq) return 'exact';
  if (sameMultiset(ta, tb)) return 'exact';
  // subset : nom partiel (tous les mots SAISIS présents dans le nom, ou saisie compacte ⊂ nom)
  if (allTokensIn(ta, tb)) return 'subset';
  if (asq.length >= 4 && bsq.length >= 4 && bsq.includes(asq)) return 'subset';
  // fuzzy : COUVERTURE COMPLÈTE — chaque mot saisi retrouvé à 1-2 fautes près (ordre libre),
  // ou faute globale sur un nom d'un seul bloc. Prime sur 'superset' (un nom court inclus dans
  // la saisie ne doit pas voler la priorité à un match complet à une faute près).
  if (ta.every((t) => tb.some((u) => tokenClose(t, u)))) return 'fuzzy';
  if (asq.length >= 5 && bsq.length >= 5 && levenshtein(asq, bsq) <= 2) return 'fuzzy';
  // superset : tous les mots du NOM dans la saisie (dictée bavarde), ou nom compact ⊂ saisie
  if (allTokensIn(tb, ta)) return 'superset';
  if (asq.length >= 4 && bsq.length >= 4 && asq.includes(bsq)) return 'superset';
  // partial : recouvrement ≥ 60 % des mots saisis (nom partiel + typo), inclusion ≥ 4 comprise
  const matched = ta.filter((t) => tb.some((u) => tokenClose(t, u) || (t.length >= 4 && u.length >= 4 && (t.includes(u) || u.includes(t))))).length;
  if (matched / ta.length >= 0.6) return 'partial';
  return null;
}

module.exports = { baseNormalize, tokensOf, squashFold, levenshtein, tokenClose, compareNames, STOPWORDS };
