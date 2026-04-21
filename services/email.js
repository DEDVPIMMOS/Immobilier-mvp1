/**
 * Service email — Resend
 * Envoi du CR vendeur après visite
 */
const { Resend } = require('resend');

const resend = new Resend(process.env.RESEND_API_KEY);

/**
 * Envoie le compte-rendu de visite au vendeur/propriétaire
 * @param {string} vendeurEmail - Email du vendeur (input_meta.email_proprietaire)
 * @param {string} acquereurNom - Nom de l'acquéreur
 * @param {string} bienAdresse - Adresse du bien visité
 * @param {string} compteRendu - Texte du CR vendeur
 * @returns {Promise<boolean>} true si envoyé
 */
async function sendCRVendeur(vendeurEmail, acquereurNom, bienAdresse, compteRendu) {
  if (!process.env.RESEND_API_KEY || !vendeurEmail || !compteRendu) {
    return false;
  }
  const from = process.env.EMAIL_FROM || 'onboarding@resend.dev';
  const html = `
    <h2>Compte-rendu de visite</h2>
    <p><strong>Acquéreur :</strong> ${escapeHtml(acquereurNom || '—')}</p>
    <p><strong>Bien :</strong> ${escapeHtml(bienAdresse || '—')}</p>
    <hr>
    <p>${(compteRendu || '').replace(/\n/g, '<br>')}</p>
  `;
  try {
    const { error } = await resend.emails.send({
      from,
      to: vendeurEmail.trim(),
      subject: `Visite ${bienAdresse || 'bien'} - ${acquereurNom || 'Acquéreur'}`,
      html,
    });
    if (error) {
      console.error('[EMAIL] Erreur Resend:', error);
      return false;
    }
    console.log('[EMAIL] CR vendeur envoyé:', vendeurEmail);
    return true;
  } catch (err) {
    console.error('[EMAIL] Erreur:', err.message);
    return false;
  }
}

function escapeHtml(s) {
  if (!s) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

module.exports = { sendCRVendeur };
