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
- < 20 mots -> "Appel trop court"
- Diarisation 1 speaker -> flag diarisation_fiable: false

## Changelog
- Initial : pipeline transcription + analyse + feedback WA
