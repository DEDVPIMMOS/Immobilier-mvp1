# Analytics — Stats dashboard, recherche, prédictions IA
Stats KPI, recherche globale, résumé hebdo, analyse réponse acquéreur, prédictions achat, recommandations biens.

## Fichiers
| Fichier | Rôle | Lignes |
|---------|------|--------|
| analytics.js | 11 endpoints stats/search/predictions | 302 |
| index.js | Barrel export | 1 |

## Endpoints (préfixe /api/mvp2/)
| Méthode | Route | Description |
|---------|-------|-------------|
| GET | search | Recherche acquéreurs + biens (max 20) |
| POST | analyze-response | Analyse réponse acquéreur (Groq) |
| GET | tags | Liste tags |
| GET | activity | Timeline combinée jobs+actions+events |
| GET | jobs | Liste jobs paginée (max 50) |
| GET | stats | Stats dashboard (counts par score) |
| GET | weekly-summary | Tendances 7j vs 7-14j |
| GET | analytics | Évolution scores, conversion, top biens |
| GET | priorites | Actions prioritaires classées |
| GET | predictions/:id | Probabilité achat + facteurs |
| GET | recommendations/:id | Recommandations biens |

## Tables : acquereurs, biens, jobs, actions_suivi, timeline_events, dossiers_ab, tags, acquereur_score_history
## Env vars : GROQ_API_KEY
## Dépend de : shared (supabase, helpers/groqFetch/extractFirstJSON/sanitizeForPrompt)

## Changelog
- POST /api/mvp2/track + GET /api/mvp2/metrics ajoutés (adoption agent)
- 69a52b4 refactor: restructuration modules
