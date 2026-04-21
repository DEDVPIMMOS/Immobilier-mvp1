# SKILL — Upload Photos WhatsApp

Module d'upload photos sécurisé par token 24h : prospect ouvre un lien, envoie ses photos, elles arrivent dans Supabase Storage et l'agent est notifié sur WhatsApp.

## Fichiers

| Fichier | Rôle | Lignes |
|---------|------|--------|
| index.js | Exporte router + generateUploadLink | 10 |
| uploadHandler.js | Token 24h, page HTML, réception multer, Storage, notif WhatsApp | 195 |

## Routes

| Route | Méthode | Auth | Description |
|-------|---------|------|-------------|
| /upload/:token | GET | Token 24h | Sert photo-upload.html ou page 410 si expiré |
| /api/upload/photos/:token | POST | Token 24h | Multipart upload → Storage → notif agent |

## Tables Supabase

| Table | Accès | Usage |
|-------|-------|-------|
| upload_tokens | INSERT + SELECT + UPDATE | Création token, validation, marquage used |
| biens | SELECT + UPDATE | Adresse pour notif, enregistrement URLs photos (colonne photos jsonb) |
| agents | SELECT | Téléphone agent pour notif WhatsApp |

## Storage Supabase

- Bucket : `biens-photos`
- Chemin : `biens/{bien_id}/{timestamp}_{filename}`
- Types acceptés : jpeg, jpg, png, gif, webp, heic, heif
- Limites : 20 fichiers max, 10 Mo par fichier

## Dépendances inter-modules

- **whatsapp/client.js** : `sendTextMessage` pour notifier l'agent
- **whatsapp/commands.js** : commande qui appelle `generateUploadLink` pour envoyer le lien
- **routes/index.js** : `router.use(require('../modules/upload'))` — enregistrement

## Edge cases

- Token invalide (mauvais format, pas hex 64 chars) : rejeté immédiatement
- Token expiré (> 24h) : page 410 "Lien expiré"
- Token déjà utilisé : rejeté (marqué used même si upload partiel)
- Upload partiel (certains fichiers échouent) : token marqué used, réponse avec count + errors
- agent_id null sur le bien : pas de notif WhatsApp (silencieux)
- Bucket `biens-photos` inexistant : upload échoue (erreur Storage)
- Colonne `photos` absente de la table biens : try/catch ignore l'erreur
- Nom de fichier avec caractères spéciaux : sanitisé (remplacé par `_`)
- Multer errors : handler dédié (413 file size, 400 file count)
