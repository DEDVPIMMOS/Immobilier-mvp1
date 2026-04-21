# Skill — Travailler dans le module Pipeline

## Modifier le CR généré
1. Prompt système → prompts.js (STRUCTURED_SYSTEM)
2. Parsing → prompts.js (parseStructuredResponse)
3. Si nouveau champ JSON → ajouter parsing avec fallback null (rétrocompat)
4. MAX_TOKENS = 8000 — ne JAMAIS descendre en dessous
5. Filet de sécurité : tryRepairTruncated() gère les JSON coupés

## Modifier le pipeline audio
- Orchestrateur : pipeline.js (runTranscriptionPipeline)
- Transcription : Deepgram via shared/transcription.js
- Fallback : AssemblyAI → Groq Whisper
- Mode dictée : dictee.js (pipeline séparé, plus rapide)

## Modifier la persistance post-CR
- Upsert acquéreur/bien/dossier → db-upsert.js
- Actions + emails + scoring → post-job-actions.js
- identifiants_visite extrait automatiquement : nom_acquereur, bien_adresse, nom_proprietaire
- dedupNorm() pour déduplication avant merge arrays

## Job states
UPLOADED → TRANSCRIBING → analyse/rédaction → WRITING → DONE | FAILED
Agent status : GENERATED → VALIDATED → MODIFIED | SENT

## Piège mortel
Ajouter un champ au JSON sans augmenter MAX_TOKENS → finish_reason=length → JSON tronqué → CR cassé
