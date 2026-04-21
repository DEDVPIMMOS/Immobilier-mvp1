# CRM — Acquéreurs, biens, dossiers AB, actions, matchmaker
Coeur du dashboard agent. CRUD complet + enrichissement IA (prochain move, diagnostic, matchmaker).

## Fichiers
| Fichier | Rôle | Lignes |
|---------|------|--------|
| biens.js | CRUD biens + diagnostic IA + CR vendeur J+7 | 395 |
| actions.js | CRUD actions, filtres, export CSV, relance auto J+7 | 303 |
| acquereurs.js | Profil, PATCH, tags, search, export CSV | 273 |
| dossiers-ab.js | Dossier complet, timeline, relance IA | 219 |
| dossier-nego.js | Suivi négociation (offre, contre-offre, accord) | 150 |
| acquereurs-analytics.js | Prochain move IA, critères, score history | 155 |
| matchmaker.js | Matching acquéreur × biens externes (vectoriel) | 141 |
| matchmaker-interne.js | Matching acquéreur × biens portefeuille agence | 180 |
| acquereurs-list.js | Liste paginée enrichie | 128 |
| dossier-situation.js | Update situation texte/vocal → IA | 112 |
| dossier-cr-suivi.js | CR vendeur de suivi J+12 | 106 |
| preferences.js | Préférences agent (délais, CR) | 55 |
| index.js | Barrel export | 10 |

## Endpoints (préfixe /api/mvp2/)
acquereurs, acquereurs/search, acquereurs/export, acquereur/:id, acquereur/:id/tags, acquereur/:id/prochain-move, acquereur/:id/criteres-consolides, acquereur/:id/score-history, acquereur/:id/matchmaker, bien(s), bien/:id, bien/:id/diagnostic, bien/:id/cr-j7, biens/stats, dossier/:id, dossier/:id/timeline, dossier/:acqId/:bienId/timeline, dossier/:acqId/:bienId/crs, dossier/:acqId/:bienId/generer-relance, dossier/:acqId/:bienId/update-situation, dossier/:acqId/:bienId/cr-suivi, actions, actions/count, actions/export, action/:id, preferences

## Tables : acquereurs, biens, dossiers_ab, jobs, actions_suivi, timeline_events, tags, acquereur_tags, acquereur_score_history, biens_externes, agent_preferences
## Env vars : GROQ_API_KEY
## Dépend de : scoring, relance, pipeline (transcribeWithGroqWhisper), shared, validation/mvp2-schemas, services/sms

## Bugs résolus (ne pas réintroduire)
- dossier_ab (sans s) → TOUJOURS dossiers_ab (5150121)
- biens.statut n'existe pas en base → dérivé depuis dossiers_ab
- PATCH sans validation → allowlist de champs explicite

## Changelog
- Matchmaker v2 : findMatchsForNewBien retiré de matchmaker-interne.js, remplacé par
  module séparé src/modules/matchmaker/ (scorer pur + matcher + notifier). Route
  GET /matchs-internes (inverse acq→biens) reste ici. biens.js POST utilise
  matchmaker/matcher.findMatchesForBien en async (setImmediate).
- Suivi négociation (dossier-nego.js) : POST/GET /dossier/:id/nego + frontend barre progression
- Matchmaker interne ajouté (matchmaker-interne.js + notif WhatsApp sur POST bien)
- c6731a9 feat: module migration CRM complet
- 69a52b4 refactor: restructuration modules
