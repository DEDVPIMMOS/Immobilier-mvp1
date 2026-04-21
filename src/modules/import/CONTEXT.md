# Import — Migration CRM par CSV + enrichissement IA
Import bulk CSV (biens, acquéreurs, visites) avec dédoublonnage et matching. Enrichissement IA dossiers via Groq.

## Fichiers
| Fichier | Rôle | Lignes |
|---------|------|--------|
| import.js | 4 endpoints : import biens/acquéreurs/visites + enrichissement | 304 |
| index.js | Barrel export | 1 |

## Endpoints
| Méthode | Route | Description |
|---------|-------|-------------|
| POST | /api/mvp2/import/biens | Import CSV biens |
| POST | /api/mvp2/import/acquereurs | Import CSV acquéreurs |
| POST | /api/mvp2/import/visites | Import visites + matching dossier |
| POST | /api/mvp2/dossier/:id/enrich-import | Enrichissement IA dossier importé |

## Tables : biens, acquereurs, dossiers_ab, timeline_events, actions_suivi
## Env vars : GROQ_API_KEY
## Dépend de : shared (supabase, helpers/groqFetch)

## Changelog
- 69a52b4 refactor: restructuration modules — chaque dossier = un contexte isolé
