/**
 * snapss/short-route.js — Redirecteur public du shortener maison.
 * GET /w/:code → ouvre DIRECTEMENT la conversation WhatsApp avec le prospect (message pré-rempli),
 * sans la page intermédiaire "Continuer vers WhatsApp" de wa.me.
 *
 * Pourquoi pas un simple 302 vers wa.me : wa.me est une page web qui affiche un écran de choix
 * (surtout dans le navigateur in-app de WhatsApp, qui ne peut pas se deep-linker lui-même). On sert
 * donc une mini-page qui déclenche le schéma natif `whatsapp://send?phone=..&text=..` (ouvre l'app
 * direct), avec repli `https://wa.me/..?text=..` pour desktop / app absente (garde visibility pour ne
 * pas rouvrir wa.me quand l'app a pris la main).
 *
 * Sécurité : rate-limit par IP (anti-énumération), double garde anti open-redirect (WA_RE : la cible
 * stockée reste wa.me), échappement HTML/JS du numéro (chiffres) et du texte (percent-encodé).
 */

const express = require('express');
const router = express.Router();
const { resolveShortLink, WA_RE } = require('./shortener');

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

// Extrait { num, text } d'une cible wa.me / api.whatsapp.com validée. text décodé (searchParams).
function parseWa(target) {
  try {
    const u = new URL(target);
    const host = u.hostname.toLowerCase();
    if (host === 'wa.me') {
      return { num: u.pathname.replace(/\D/g, ''), text: u.searchParams.get('text') || '' };
    }
    if (host === 'api.whatsapp.com') {
      return { num: (u.searchParams.get('phone') || '').replace(/\D/g, ''), text: u.searchParams.get('text') || '' };
    }
  } catch (_) { /* URL invalide */ }
  return null;
}

router.get('/w/:code', async (req, res) => {
  // Throttle anti-énumération (le target contient le tel + le pitch du prospect).
  const rl = req.app && req.app.locals && req.app.locals.rateLimit;
  if (typeof rl === 'function') {
    const ip = req.ip || (req.connection && req.connection.remoteAddress) || 'unknown';
    if (rl(`short:${ip}`, 60, 60 * 1000)) {
      return res.status(429).type('text/plain; charset=utf-8').send('Trop de requêtes, réessaie dans un instant.');
    }
  }

  let target = null;
  try { target = await resolveShortLink(req.params.code); }
  catch (e) { console.error('[short-route] resolve KO:', e.message); }

  const parsed = (target && WA_RE.test(target)) ? parseWa(target) : null;
  if (!parsed || !parsed.num) {
    return res.status(404).type('text/plain; charset=utf-8').send('Lien expiré ou introuvable.');
  }

  // Reconstruit les deux liens à partir des champs validés (num = chiffres, text ré-encodé proprement).
  const enc = encodeURIComponent(parsed.text);
  const appUrl = `whatsapp://send?phone=${parsed.num}&text=${enc}`;      // ouvre l'app directement
  const webUrl = `https://wa.me/${parsed.num}?text=${enc}`;             // repli desktop / app absente

  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Ouverture de WhatsApp…</title></head>
<body style="font-family:system-ui,-apple-system,sans-serif;text-align:center;padding:2.5rem 1rem;color:#111">
<p style="font-size:1.05rem">Ouverture de WhatsApp…</p>
<p><a id="fallback" href="${escapeHtml(webUrl)}" style="color:#075e54;font-weight:600">Si rien ne se passe, appuie ici.</a></p>
<script>(function(){
  var app=${JSON.stringify(appUrl)}, web=${JSON.stringify(webUrl)}, cancelled=false;
  function cancel(){ cancelled=true; }  // l'app a pris la main (mobile OU desktop) : on n'ouvre pas wa.me
  window.addEventListener('blur', cancel);
  window.addEventListener('pagehide', cancel);
  document.addEventListener('visibilitychange', function(){ if(document.hidden) cancel(); });
  window.location.href=app;               // deep link natif (pas de page de choix wa.me)
  setTimeout(function(){                   // repli wa.me UNIQUEMENT si l'app ne s'est pas ouverte (desktop sans app)
    if(!cancelled && !document.hidden) window.location.href=web;
  }, 1500);
})();</script>
</body></html>`;

  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow'); // PII (tel + pitch) dans le corps → jamais indexé
  return res.status(200).type('text/html; charset=utf-8').send(html);
});

module.exports = router;
