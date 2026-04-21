/**
 * parser.js — Extraction Groq d'un email de lead portail (SeLoger / LeBonCoin / Bienici)
 *
 * Entrée  : sujet + corps brut d'un email Postmark Inbound
 * Sortie  : fiche JSON stricte — champ absent = null, jamais inventer
 */

const { callGroq, extractContent } = require('../../shared/groq-client');

const VALID_PORTALS = ['SeLoger', 'LeBonCoin', 'Bienici', 'autre'];

const EXTRACTION_PROMPT = `Tu extrais les informations d'un email de prospect immobilier envoyé depuis un portail (SeLoger, LeBonCoin, Bienici).

Réponds UNIQUEMENT avec un JSON strict avec ces champs :
{
  "nom": string | null,                              // nom complet du prospect
  "email": string | null,                            // email du prospect, PAS celui du portail
  "telephone": string | null,                        // format E.164 si possible (+33...), sinon brut
  "bien_reference": string | null,                   // référence annonce (ex: "ABCD-1234")
  "bien_adresse": string | null,                     // adresse / quartier / arrondissement du bien
  "budget_estime": number | null,                    // budget en euros
  "message": string | null,                          // message libre du prospect, sans boilerplate portail
  "portail_source": "SeLoger"|"LeBonCoin"|"Bienici"|"autre" | null
}

RÈGLES ABSOLUES :
- Si une info N'EST PAS explicitement mentionnée dans l'email → null. Jamais inventer.
- Email du prospect ≠ noreply@seloger.com / no-reply@leboncoin.fr / contact@bienici.com : si seul l'email portail est visible, renvoie null.
- Téléphone : normalise en +33XXXXXXXXX si format français (06/07 → +336/+337). Sinon renvoie tel quel.
- budget_estime : "500K" → 500000, "1,2M" → 1200000, "jusqu'à 800 000 €" → 800000.
- message : enlève les signatures automatiques des portails ("Cordialement, l'équipe SeLoger", etc.).
- portail_source : identifie via domaine expéditeur (seloger → SeLoger, leboncoin → LeBonCoin, bienici → Bienici, sinon autre).`;

function normalizePhone(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const digits = raw.replace(/[^\d+]/g, '');
  if (!digits) return null;
  if (digits.startsWith('+')) return digits;
  if (digits.startsWith('00')) return '+' + digits.slice(2);
  if (/^0[67]\d{8}$/.test(digits)) return '+33' + digits.slice(1);
  if (/^33\d{9}$/.test(digits)) return '+' + digits;
  return digits;
}

function isValidEmail(e) {
  return typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
}

function isPortalNoReply(email) {
  return /noreply|no-reply|donotreply|do-not-reply/i.test(String(email || ''));
}

async function extractLead(subject, body) {
  const input = `SUJET: ${String(subject || '').slice(0, 300)}\n\nCORPS:\n${String(body || '').slice(0, 6000)}`;

  const data = await callGroq(
    [
      { role: 'system', content: EXTRACTION_PROMPT },
      { role: 'user', content: input },
    ],
    { temperature: 0, max_tokens: 500, json: true, module: 'leads-parser' },
  );

  const raw = extractContent(data);
  if (!raw) throw new Error('Extraction Groq vide');

  const parsed = JSON.parse(raw);

  const email = isValidEmail(parsed.email) && !isPortalNoReply(parsed.email)
    ? parsed.email.trim().toLowerCase()
    : null;

  const budget = Number.isFinite(parsed.budget_estime)
    ? Math.round(parsed.budget_estime)
    : null;

  const portail = VALID_PORTALS.includes(parsed.portail_source)
    ? parsed.portail_source
    : null;

  return {
    nom: typeof parsed.nom === 'string' && parsed.nom.trim() ? parsed.nom.trim() : null,
    email,
    telephone: normalizePhone(parsed.telephone),
    bien_reference: typeof parsed.bien_reference === 'string' && parsed.bien_reference.trim()
      ? parsed.bien_reference.trim()
      : null,
    bien_adresse: typeof parsed.bien_adresse === 'string' && parsed.bien_adresse.trim()
      ? parsed.bien_adresse.trim()
      : null,
    budget_estime: budget,
    message: typeof parsed.message === 'string' && parsed.message.trim()
      ? parsed.message.trim().slice(0, 2000)
      : null,
    portail_source: portail,
  };
}

module.exports = {
  extractLead,
  normalizePhone,
  isValidEmail,
  isPortalNoReply,
  VALID_PORTALS,
};
