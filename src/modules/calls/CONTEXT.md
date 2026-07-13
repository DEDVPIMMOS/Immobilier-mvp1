# Calls — Pipeline analyse appels commerciaux B2B

## Role
Coeur du projet. Recoit un audio d'appel commercial, transcrit via Deepgram avec diarisation, analyse via Groq en JSON strict, et renvoie un feedback factuel sur WhatsApp.

## Fichiers

| Fichier        | Role                                        |
|----------------|---------------------------------------------|
| pipeline.js    | Orchestrateur principal                     |
| transcribe.js  | Appel Deepgram Nova-2 FR                    |
| analyze.js     | Prompt Groq — JSON strict, 0 hallucination  |
| feedback.js    | Formatte message WhatsApp final             |

## Flow

audio WhatsApp -> Deepgram (diarize) -> Groq analyse JSON strict -> feedback WhatsApp -> stockage Supabase

## Tables : calls, prospects

## Regles
- MAX_TOKENS Groq >= 8000
- sanitizeForPrompt() avant envoi a Groq
- .maybeSingle() jamais .single()
- Audio > 25MB -> rejet
- transcript vide (0 mot apres trim) -> "Vocal non transcrit, redicte" (echec Deepgram, pas un seuil de duree ; un vocal de 2-3 mots part a l'analyse)
- Diarisation 1 speaker -> flag diarisation_fiable: false

## Changelog
- Initial : pipeline transcription + analyse + feedback WA
- 2026-07-13 : gate "trop court" (< 20 mots) remplacee par detection de transcript reellement vide. Un CR court mais informatif ("annule, reporte jeudi", "pas interesse, mort") passe a l'analyse. Flag retour tooShort -> emptyTranscript.
