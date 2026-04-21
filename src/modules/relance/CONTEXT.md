# Relance — Relances personnalisées frein-first + embeddings acquéreurs
Pipeline 5 étapes : contexte → plan Groq → recherche Tavily → matching biens → rédaction finale.

## Fichiers
| Fichier | Rôle | Lignes |
|---------|------|--------|
| relance-pipeline.js | Pipeline 5 étapes + findDossierByAcqBien | 397 |
| embedding.js | Profil acquéreur Groq + embedding OpenAI 1536 dim | 134 |
| index.js | Barrel export | 4 |

## Endpoints
| Méthode | Route | Description |
|---------|-------|-------------|
| POST | /api/mvp2/dossier/:acqId/:bienId/generer-relance | Générer relance personnalisée |
(Route définie dans crm/dossiers-ab.js, logique ici)

## Tables : acquereurs, dossiers_ab, biens, jobs, timeline_events
## RPC : match_biens_externes (recherche vectorielle)
## Env vars : GROQ_API_KEY, OPENAI_API_KEY, TAVILY_API_KEY
## Dépend de : shared (supabase, helpers, retry)

## Bugs résolus
- Tavily timeout → Promise.race 5s obligatoire
- Mode pivoter sans embedding → fallback lever_frein

## Changelog
- 69a52b4 refactor: restructuration modules — chaque dossier = un contexte isolé
