# Shared — Code partagé entre tous les modules
Client Supabase, helpers, abstractions LLM/transcription, dates, retry. Aucune dépendance inter-module.

## Fichiers
| Fichier | Rôle | Lignes |
|---------|------|--------|
| transcription.js | Deepgram Nova-2, AssemblyAI, Groq Whisper (FR) | 229 |
| llm.js | Abstractions Groq (analyzeDictation, genererRelance) | 101 |
| helpers.js | extractFirstJSON, sanitizeForPrompt, groqFetch, isValidUUID, mergeLists | 80 |
| retry.js | withRetry 3 tentatives, backoff 1s/2s/4s | 62 |
| date.js | parseDelaiToDate (J+N), calculateNextDate, isOverdue | 48 |
| supabase.js | Client Supabase singleton (service_role bypass RLS) | 15 |

## Env vars : SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY, GROQ_API_KEY, DEEPGRAM_API_KEY, ASSEMBLYAI_API_KEY
## Tables : toutes (via client partagé) — schéma complet dans SCHEMA.md racine
## Dépendances : aucune (feuille du graphe de dépendances)

## Changelog
- 69a52b4 refactor: restructuration modules — chaque dossier = un contexte isolé
