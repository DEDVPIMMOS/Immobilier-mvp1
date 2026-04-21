# Skill — Travailler dans les modules partagés (shared/)

## Règle fondamentale
Aucun fichier ici ne doit importer depuis src/modules/. C'est une feuille du graphe.

## supabase.js
Client singleton. service_role bypass RLS, anon_key en fallback.
Ne JAMAIS instancier un deuxième client — toujours require('./supabase').

## helpers.js
- groqFetch(url, options, timeoutMs=120000) : fetch + AbortController
- sanitizeForPrompt(str, maxLen) : supprime [INST], <<SYS>>, limite longueur
- extractFirstJSON(str) : extrait premier objet JSON d'un texte mixte
- isValidUUID(s) : regex validation UUID
- mergeLists(existing, incoming) : merge arrays sans doublons

## transcription.js
Deepgram Nova-2 (primaire) → AssemblyAI (fallback) → Groq Whisper (fallback)
Toutes en français. getAudioDuration via ffprobe.

## date.js
- parseDelaiToDate("J+2") → Date ISO
- calculateNextDate(delai) → Date ISO (défaut J+2)
- isOverdue(date) → boolean

## retry.js
- withRetry(fn, maxAttempts=3) : backoff 1s, 2s, 4s
- Skip retry sur 400/401 Groq (erreur permanente)
- Retry sur 429, 503, ECONNRESET, ETIMEDOUT
