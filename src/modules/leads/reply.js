/**
 * reply.js — Envoi de la réponse email au prospect via Resend + lien wa.me pré-rempli
 *
 * Entrée  : fiche lead parsée (voir parser.js)
 * Sortie  : { sent: bool, id?: string, reason?: string }
 *
 * Skip silencieux si RESEND_API_KEY ou email prospect absents — ne throw que sur échec Resend.
 */

const { Resend } = require('resend');

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function bienLabel(fiche) {
  return fiche.bien_adresse || fiche.bien_reference || 'votre bien';
}

function firstName(nom) {
  if (!nom || typeof nom !== 'string') return null;
  return nom.trim().split(/\s+/)[0];
}

/**
 * Construit l'URL wa.me pré-remplie.
 * agentPhone : "33612345678" ou "+33612345678" — tous non-digits retirés.
 */
function buildWaMeUrl(agentPhone, leadName, bien) {
  const phone = String(agentPhone || '').replace(/\D/g, '');
  if (!phone) return null;
  const nom = leadName || 'le prospect';
  const bienText = bien || 'votre annonce';
  const text = `Bonjour, je suis ${nom} et je souhaite visiter ${bienText}`;
  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}

function buildSubject(fiche) {
  const bien = fiche.bien_adresse || fiche.bien_reference;
  return bien ? `Votre demande — ${bien}` : 'Votre demande';
}

function buildBody(fiche, waUrl) {
  const prenom = firstName(fiche.nom);
  const hello = prenom ? `Bonjour ${prenom},` : 'Bonjour,';
  const bien = bienLabel(fiche);

  const lines = [
    hello,
    '',
    `Merci pour votre intérêt concernant ${bien}.`,
    '',
    "Pour avancer plus vite, contactez-moi directement sur WhatsApp — je vous réponds en quelques minutes et nous pourrons caler une visite :",
    '',
    waUrl || '(WhatsApp temporairement indisponible — je vous recontacte très vite.)',
    '',
    'À très vite,',
    "L'équipe",
  ];
  const text = lines.join('\n');

  const btn = waUrl
    ? `<p style="margin:24px 0"><a href="${waUrl}" style="display:inline-block;background:#25D366;color:#fff;padding:14px 24px;text-decoration:none;border-radius:8px;font-weight:600;font-size:15px">💬 Ouvrir WhatsApp</a></p>`
    : `<p style="color:#666;font-style:italic">WhatsApp temporairement indisponible — je vous recontacte très vite.</p>`;

  const html = `<div style="font-family:-apple-system,'Segoe UI',sans-serif;color:#1a1a1a;line-height:1.6;max-width:560px">
  <p>${escapeHtml(hello)}</p>
  <p>Merci pour votre intérêt concernant <strong>${escapeHtml(bien)}</strong>.</p>
  <p>Pour avancer plus vite, contactez-moi directement sur WhatsApp — je vous réponds en quelques minutes et nous pourrons caler une visite :</p>
  ${btn}
  <p style="margin-top:24px">À très vite,<br/>L'équipe</p>
</div>`;

  return { text, html };
}

function resolveFrom() {
  const domain = process.env.LEADS_EMAIL_DOMAIN;
  if (domain) return domain.includes('@') ? domain : `leads@${domain}`;
  return process.env.EMAIL_FROM || 'leads@immos.tech';
}

async function sendReplyEmail(fiche) {
  if (!fiche || !fiche.email) {
    return { sent: false, reason: 'no_email' };
  }
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn('[LEADS reply] RESEND_API_KEY absent → skip');
    return { sent: false, reason: 'no_api_key' };
  }

  const from = resolveFrom();
  const waUrl = buildWaMeUrl(process.env.AGENT_PHONE, fiche.nom, bienLabel(fiche));
  const { text, html } = buildBody(fiche, waUrl);
  const subject = buildSubject(fiche);

  const resend = new Resend(apiKey);
  const result = await resend.emails.send({
    from, to: fiche.email, subject, text, html,
  });

  if (result.error) {
    throw new Error('Resend: ' + (result.error.message || JSON.stringify(result.error)));
  }
  return { sent: true, id: result.data?.id || null };
}

module.exports = {
  sendReplyEmail,
  buildWaMeUrl,
  buildSubject,
  buildBody,
  bienLabel,
};
