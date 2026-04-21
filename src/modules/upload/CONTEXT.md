# CONTEXT — Upload Photos WhatsApp

## Ce qui est implémenté

Flow complet : agent demande lien → prospect reçoit lien 24h → upload photos → Supabase Storage → notif WhatsApp agent.

1. `generateUploadLink(bienId)` crée un token 24h dans `upload_tokens`, retourne l'URL
2. GET `/upload/:token` sert la page HTML `public/photo-upload.html` (vérifie token côté serveur)
3. POST `/api/upload/photos/:token` reçoit les images (multer, max 20 fichiers, max 10 Mo chacun)
4. Upload vers Supabase Storage bucket `biens-photos` (chemin : `biens/{bien_id}/{timestamp}_{filename}`)
5. Enregistre les URLs publiques dans `biens.photos` (colonne jsonb)
6. Marque le token comme utilisé
7. Notifie l'agent via WhatsApp ("📸 X photo(s) reçue(s) pour [adresse] ✅")

## Routes

| Route | Méthode | Auth | Description |
|-------|---------|------|-------------|
| /upload/:token | GET | Token 24h | Page HTML upload |
| /api/upload/photos/:token | POST | Token 24h | Réception multipart photos |

## Variables d'environnement

| Variable | Rôle |
|----------|------|
| BASE_URL | URL de base pour générer les liens (fallback localhost:3000) |
| SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY | Storage upload |

## Ce qui manque

- Compression/resize des images avant stockage
- Galerie visualisation dans le CRM
- Suppression de photos
- Le bucket `biens-photos` doit être créé manuellement dans Supabase Storage
