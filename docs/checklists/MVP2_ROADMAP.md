# MVP2 — Roadmap rapide

Migration OK ✅ — On enchaîne.

---

## Phase 1 : Dashboard acquéreurs (1 page)

**Objectif** : Voir la liste des acquéreurs avec leur dernier bien visité et statut.

**Fichiers à créer** :
- `public/dashboard.html` — page unique
- Route `GET /dashboard` dans server.js
- Route `GET /api/acquereurs` dans server.js

**Contenu de la page** :
- Liste des acquéreurs (vue `dossiers_ab`)
- Colonnes : nom, email/tél, bien visité, intention_score, date relance
- Tri : date visite DESC (derniers en haut)
- Clic sur une ligne → lien vers `/job/:id` du dernier job
- Thème identique (toit-bg, accent, Playfair Display)

**API** :
```js
// GET /api/acquereurs
// SELECT * FROM dossiers_ab ORDER BY derniere_visite_at DESC LIMIT 100
```

---

## Phase 2 : Filtres + priorité visuelle

- Badge Chaud / Tiède / Froid (vue `dashboard_priorites` a déjà `priorite_visuelle`)
- Filtre par statut (chaud / tiède / froid)
- Filtre par date relance (à relancer cette semaine)

---

## Phase 3 : Détail acquéreur

- Page `/acquereur/:id`
- Historique des visites (jobs où acquereur_id = X)
- Dernier CR vendeur + CR interne
- Bouton "Relancer" (placeholder ou mailto)

---

## Phase 4 : Actions de suivi (optionnel)

- Remplir `actions_suivi` depuis `structured_output.action_immediate` à chaque job DONE
- Liste des actions à faire sur le dashboard

---

## Ordre d'attaque

| # | Tâche | Temps estimé |
|---|-------|--------------|
| 1 | Route `/api/acquereurs` + `/dashboard` | 15 min |
| 2 | Page `dashboard.html` avec liste | 45 min |
| 3 | Lien vers job + style | 15 min |
| 4 | Filtres (phase 2) | 30 min |

**Total phase 1** : ~2h

---

## Commencer maintenant

Dis-moi : **"go phase 1"** et je crée la route API + la page dashboard de base.
