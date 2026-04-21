# Pipeline — Transcription audio → CR structuré → Persistance
Orchestre : upload audio → ffmpeg WAV → Deepgram/Groq transcription → Groq LLM CR → upsert acquéreur/bien/dossier.

## Fichiers
| Fichier | Rôle | Lignes |
|---------|------|--------|
| pipeline.js | Orchestrateur principal (transcription, LLM, jobs) | 419 |
| upload.js | Routes Express, upload audio, job CRUD, refinement | 402 |
| prompts.js | Prompts LLM STRUCTURED_SYSTEM + parsing | 246 |
| db-upsert.js | Upsert acquéreur/bien/dossier_ab | 151 |
| post-job-actions.js | Actions post-job : relance J+2, email, timeline | 108 |
| dictee.js | Pipeline dictée rapide (analyze, checkpoints) | 104 |
| job-pipeline.js | Stubs Phase 2.2 (TODO) | 43 |
| index.js | Barrel export | 7 |

## Endpoints
| Méthode | Route | Description |
|---------|-------|-------------|
| POST | /api/upload | Upload audio, création job |
| POST | /api/upload-dictation | Upload dictée, transcription, CR |
| POST | /api/analyze | Analyse transcript sans job |
| POST | /api/refine-cr | Raffiner CR vendeur/interne |
| GET | /api/job | Détails job par job_id |
| POST | /api/job/:id/validate,regenerate,send,save-edited | Actions job |
| POST | /api/analyze-chunk | Détection thèmes temps réel |
| GET | /api/acquereurs | Liste dossiers_ab dashboard |

## Tables : jobs, acquereurs, biens, dossiers_ab, actions_suivi, timeline_events, agent_preferences, audio (storage)
## Env vars : GROQ_API_KEY, DEEPGRAM_API_KEY, ASSEMBLYAI_API_KEY, RESEND_API_KEY, WEBHOOK_URL
## Dépend de : scoring (deriveStatutFromScore, calculatePriorite), shared (supabase, helpers, date), middleware/auth

## Bugs résolus (ne pas réintroduire)
- MAX_TOKENS 6000→8000 : JSON tronqué si trop bas (5a69e31)
- output_internal NULL → parseStructuredResponse fallback sur chaque champ

## Changelog
- Error logger centralisé intégré
- 69a52b4 refactor: restructuration modules
