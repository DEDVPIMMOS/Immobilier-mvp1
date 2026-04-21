# Fix liens cassés — dashboard-frontend.html + backend routes

## Bugs identifiés
Cause racine : `jobs.bien_id` souvent NULL → fake IDs → crash au detail

## Plan
- [x] Fix 1 : `renderAcquereurDetail` — ne générer lien dossier que si `bien_id` est UUID réel
- [x] Fix 2 : `renderBiensList` — dedup par adresse normalisée + filtrer UUID-only
- [x] Fix 3 : `renderDossier` — skip fetchApi si bienId n'est pas UUID
- [x] Fix 4 : `/api/mvp2/acquereurs` — `intention_score` n'existe pas sur table `dossiers_ab` → changer pour query `acquereurs` directement
- [x] Fix 5 : `/api/mvp2/biens` — route disparue de server.js → re-ajoutée avec nb_visites_30j + top_acquereur
- [x] `dossiers_ab` — 4 rows présentes (backfill exécuté)

## État final serveur
- `/api/mvp2/acquereurs` → 4 acquéreurs ✅
- `/api/mvp2/biens` → 4 biens ✅
- `dossiers_ab` → 4 rows ✅
- `dashboard-frontend.html` → liens UUID-safe ✅

## Prochaines étapes (si demandé)
- [ ] Déploiement Railway
- [ ] Upgrade design dashboard-frontend.html
