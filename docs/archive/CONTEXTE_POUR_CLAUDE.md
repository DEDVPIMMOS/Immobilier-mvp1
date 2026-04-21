# Contexte projet — À coller dans Claude

## Projet : Immoilier MVP

**Stack** : Node/Express, Supabase (Postgres), Deepgram/AssemblyAI, Groq LLM.

**Flux principal** : Upload audio visite → transcription → LLM → 2 CR (vendeur + interne) → stockage.

---

## Répartition des rôles

| Rôle | Périmètre | NE PAS toucher |
|------|-----------|----------------|
| **Travailleur A** (moi) | Backend, API, données, `server.js` | `public/dashboard.html`, UI |
| **Travailleur B** | Frontend, dashboard, 3 onglets | `server.js` |

---

## État actuel — Backend MVP2 (fini)

### Tables Supabase
- `jobs` : status, bien_id, acquereur_id, structured_output
- `acquereurs` : intention_score, derniere_visite_id
- `biens` : adresse
- `actions_suivi` : acquereur_id, bien_id, job_id, type, type_action, date_prevue, statut

### Vues
- `dossiers_ab` : acquéreur + dernier bien visité + CR
- `dashboard_priorites` : acquéreur + priorite_visuelle (Chaud/Tiede/Froid)

### Endpoints API MVP2

| Endpoint | Rôle |
|---------|------|
| POST /api/mvp2/backfill-acquereur-ids | Lie jobs DONE → acquereurs |
| POST /api/mvp2/seed-action | Crée 1 action test |
| GET /api/mvp2/actions?date=YYYY-MM-DD | Actions à faire (statut a_faire, date_prevue ≤ jour) |
| PATCH /api/mvp2/action/:id | Met à jour statut (fait/a_faire/ignoree) |
| GET /api/mvp2/acquereurs | Liste dossiers_ab triés par intention_score |
| GET /api/mvp2/acquereur/:id | Détail + historique_visites + actions |
| GET /api/mvp2/bien/:id | Détail bien + dossiers_ab |
| GET /api/mvp2/stats?date= | KPI : chauds/tièdes/froids, relances_du_jour |

### Logique interne
- `ensureInitialAction(jobId)` : appelé après job DONE, crée 1 action dans actions_suivi si acquereur_id présent.

---

## Points importants

1. **actions_suivi** : la colonne `type` est NOT NULL (Supabase). Toujours inclure `type` et `type_action` dans les inserts.

2. **GET /api/mvp2/actions** : filtre par `date_prevue ≤ date_reference`. Une action J+2 n’apparaît pas pour la date du jour → utiliser `?date=YYYY-MM-DD` avec la date prévue.

3. **Redémarrage** : après modif de `server.js`, redémarrer le serveur (Ctrl+C puis `npm start`).

---

## À faire (démo vendredi)

- [ ] Tester `curl http://localhost:3000/api/mvp2/stats` après redémarrage
- [ ] Préparer scénario : upload → pipeline → stats → actions
- [ ] 1–2 jobs DONE avec acquéreurs liés
- [ ] Backup : seed-action si besoin

---

## Fichiers clés

- `server.js` : routes MVP2 vers 1660
- `docs/LIVRABLES_MVP2_TRAVAILLEUR_A.md` : inventaire complet
- `docs/API_MVP2_FRONTEND.md` : doc API pour le frontend
- `docs/SCORE_EVOLUTIF.sql` : recalculate_intention_score + trigger + vue (exécuter dans Supabase)
- `docs/SNAPSHOT_MVP2_FINAL.md` : schéma SQL, vues

---

## Déploiement Production MVP2

**URL Railway** : https://immobilier-mvp2-production-production.up.railway.app

**Endpoints API** :
- GET /health - Santé système
- GET /api/mvp2/stats - KPI dashboard
- GET /api/mvp2/acquereurs - Liste acquéreurs
- GET /api/mvp2/acquereur/:id - Détail acquéreur
- GET /api/mvp2/bien/:id - Détail bien
- GET /api/mvp2/actions?date= - Actions du jour
- PATCH /api/mvp2/action/:id - Modifier action
- POST /api/mvp2/seed-action - Créer action test
- GET /api/mvp2/analytics - Analytics avancées
- GET /api/mvp2/tags - Liste tags
- GET /api/mvp2/priorites - 5 actions prioritaires (intelligence actionnable)
- GET /api/mvp2/predictions/:id - Prédiction probabilité achat
- GET /api/mvp2/recommendations/:id - Biens recommandés

**Statut** : Backend MVP2 déployé et opérationnel (18/02/2026)

**Analytics** : GET /api/mvp2/analytics — evolution_scores, taux_conversion, temps_moyen_entre_visites, top_biens

**Tags** : Exécuter docs/ADD_TAGS_SYSTEM.sql puis : GET /api/mvp2/tags, GET/POST /api/mvp2/acquereur/:id/tags

**Webhook** : Définir `WEBHOOK_URL` (Slack/Discord/etc.) pour recevoir une alerte POST quand un acquéreur chaud (score ≥ 8) est créé.
