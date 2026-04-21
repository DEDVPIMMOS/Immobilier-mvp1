/**
 * modules/upload/uploadHandler.js
 * Génération de liens d'upload sécurisés + réception photos WhatsApp
 * Token 24h → Supabase Storage bucket biens-photos
 */

const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const path = require('path');
const router = express.Router();

const { supabase } = require('../../shared/supabase');
const { sendTextMessage } = require('../whatsapp/client');

const BUCKET = 'biens-photos';
const MAX_FILES = 20;
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB

// Multer en mémoire — on streame directement vers Supabase Storage
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE, files: MAX_FILES },
  fileFilter(_req, file, cb) {
    const ok = /^image\/(jpeg|jpg|png|gif|webp|heic|heif)$/i.test(file.mimetype);
    cb(ok ? null : new Error('Type de fichier non supporté'), ok);
  },
});

// ─── Génération lien ──────────────────────────────────────────────────────────

/**
 * Génère un token d'upload 24h et retourne l'URL complète
 * @param {string} bienId - UUID du bien
 * @returns {Promise<string>} URL d'upload
 */
async function generateUploadLink(bienId) {
  if (!supabase) throw new Error('Supabase non configuré');
  const token = crypto.randomBytes(32).toString('hex');
  const { error } = await supabase.from('upload_tokens').insert({
    bien_id: bienId,
    token,
    expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  });
  if (error) throw new Error('Erreur création token upload : ' + error.message);
  const base = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
  return `${base}/upload/${token}`;
}

// ─── Validation token ─────────────────────────────────────────────────────────

async function resolveToken(token) {
  if (!supabase) return null;
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const { data, error } = await supabase
    .from('upload_tokens')
    .select('id, bien_id, expires_at, used')
    .eq('token', token)
    .maybeSingle();
  if (error || !data) return null;
  if (data.used) return null;
  if (new Date(data.expires_at) < new Date()) return null;
  return data;
}

// ─── Page HTML upload ─────────────────────────────────────────────────────────

/**
 * GET /upload/:token — Sert la page HTML upload (token validé côté client)
 */
router.get('/upload/:token', async (req, res) => {
  const tokenRow = await resolveToken(req.params.token).catch(() => null);
  if (!tokenRow) {
    return res.status(410).send(`<!DOCTYPE html>
<html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Lien expiré — ImmOS</title>
<style>body{font-family:system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f5f5f5;color:#333;text-align:center;padding:2rem}
.logo{font-size:1.5rem;font-weight:700;color:#1a56db;margin-bottom:2rem}
h1{font-size:1.25rem;margin-bottom:.5rem}p{color:#666;font-size:.95rem}</style>
</head><body>
<div class="logo">ImmOS</div>
<h1>Lien expiré ou déjà utilisé</h1>
<p>Ce lien d'upload n'est plus valide.<br>Demande un nouveau lien à ton agent.</p>
</body></html>`);
  }
  res.sendFile(path.join(__dirname, '..', '..', '..', 'public', 'photo-upload.html'));
});

// ─── Upload photos ────────────────────────────────────────────────────────────

/**
 * POST /api/upload/photos/:token
 * Accepte multipart/form-data, max 20 fichiers, max 10 MB chacun
 */
router.post('/api/upload/photos/:token', upload.array('photos', MAX_FILES), async (req, res) => {
  try {
    const tokenRow = await resolveToken(req.params.token);
    if (!tokenRow) {
      return res.status(410).json({ error: 'Token invalide, expiré ou déjà utilisé.' });
    }

    const files = req.files || [];
    if (files.length === 0) {
      return res.status(400).json({ error: 'Aucun fichier reçu.' });
    }

    // Récupérer l'adresse du bien pour le message WhatsApp
    let adresse = '';
    if (supabase) {
      const { data: bien } = await supabase
        .from('biens').select('adresse').eq('id', tokenRow.bien_id).maybeSingle();
      adresse = bien?.adresse || '';
    }

    // Upload dans Supabase Storage
    const timestamp = Date.now();
    const uploaded = [];
    const errors = [];

    for (const file of files) {
      const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
      const storagePath = `biens/${tokenRow.bien_id}/${timestamp}_${safeName}`;
      const { error: upErr } = await supabase.storage
        .from(BUCKET)
        .upload(storagePath, file.buffer, {
          contentType: file.mimetype,
          upsert: false,
        });
      if (upErr) {
        console.error('[UPLOAD] ✗', storagePath, upErr.message);
        errors.push(file.originalname);
      } else {
        uploaded.push(storagePath);
        console.log('[UPLOAD] ✓', storagePath);
      }
    }

    // Marquer token utilisé (même si upload partiel — évite re-soumissions)
    await supabase.from('upload_tokens').update({ used: true }).eq('id', tokenRow.id);

    // Enregistrer les photos dans la table biens (colonne photos jsonb si existe)
    if (uploaded.length > 0 && supabase) {
      try {
        const urls = uploaded.map((p) => {
          const { data } = supabase.storage.from(BUCKET).getPublicUrl(p);
          return data?.publicUrl || p;
        });
        // Tentative d'enrichissement de la fiche bien (colonne photos optionnelle)
        await supabase.from('biens')
          .update({ photos: urls, updated_at: new Date().toISOString() })
          .eq('id', tokenRow.bien_id);
      } catch (_) {}
    }

    // Notification WhatsApp vers l'agent (si phone stocké dans bien ou token)
    try {
      const agentPhone = await resolveAgentPhone(tokenRow.bien_id);
      if (agentPhone && uploaded.length > 0) {
        const label = adresse ? ` pour ${adresse}` : '';
        await sendTextMessage(agentPhone, `📸 ${uploaded.length} photo(s) reçue(s)${label} ✅`);
      }
    } catch (waErr) {
      console.warn('[UPLOAD] WhatsApp non bloquant:', waErr.message);
    }

    return res.json({ success: true, count: uploaded.length, errors: errors.length ? errors : undefined });
  } catch (err) {
    console.error('[UPLOAD] Erreur:', err.message);
    return res.status(500).json({ error: 'Erreur serveur lors de l\'upload.' });
  }
});

// Multer error handler
router.use((err, _req, res, _next) => {
  if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Fichier trop volumineux (max 10 Mo).' });
  if (err?.code === 'LIMIT_FILE_COUNT') return res.status(400).json({ error: 'Maximum 20 fichiers par envoi.' });
  res.status(400).json({ error: err.message || 'Erreur upload.' });
});

// ─── Helper : retrouver le téléphone de l'agent lié au bien ──────────────────

async function resolveAgentPhone(bienId) {
  if (!supabase) return null;
  try {
    const { data: bien } = await supabase
      .from('biens').select('agent_id').eq('id', bienId).maybeSingle();
    if (!bien?.agent_id) return null;
    const { data: agent } = await supabase
      .from('agents').select('telephone').eq('id', bien.agent_id).maybeSingle();
    return agent?.telephone || null;
  } catch (_) { return null; }
}

module.exports = router;
module.exports.generateUploadLink = generateUploadLink;
