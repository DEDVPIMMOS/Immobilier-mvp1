# API MVP2 — Documentation Frontend (Travailleur B)

## 1. URL de base

**Production** :
```
https://immobilier-mvp2-production-production.up.railway.app
```

**Local** :
```
http://localhost:3000
```

---

## 2. Endpoints

### GET /api/mvp2/stats

KPI dashboard agence : compteurs chauds/tièdes/froids, relances, biens.

**Paramètres (query, optionnels)** :
| Param | Type | Défaut | Description |
|-------|------|--------|-------------|
| `date` | string | aujourd'hui | Date référence (YYYY-MM-DD) pour les relances du jour |

**Exemple** :
```http
GET /api/mvp2/stats
GET /api/mvp2/stats?date=2026-02-20
```

**Réponse 200** :
```json
{
  "acquereurs": {
    "total": 1,
    "chauds": 1,
    "tiedes": 0,
    "froids": 0
  },
  "biens": { "total": 3 },
  "actions": {
    "en_attente": 2,
    "relances_du_jour": 1
  },
  "date_reference": "2026-02-18"
}
```

**Erreurs** : 503 (Supabase non configuré), 500 (erreur serveur)

---

### GET /api/mvp2/acquereurs

Liste des dossiers acquéreur-bien (vue `dossiers_ab`), triés par intention_score décroissant.

**Paramètres** : aucun

**Exemple** :
```http
GET /api/mvp2/acquereurs
```

**Réponse 200** :
```json
[
  {
    "acquereur_id": "1ccdca87-3ba6-4aff-806a-54d7d8482013",
    "acquereur_nom": "Thomas Dupont",
    "acquereur_email": "damienlepinay2025@outlook.com",
    "acquereur_telephone": null,
    "intention_score": 8,
    "date_prochaine_relance": null,
    "action_suggeree": null,
    "bien_id": "b1ef766f-6c85-43fd-8a2b-6f3df9820ef8",
    "bien_adresse": "146 Boulevard Vincent Auriol",
    "dernier_job_id": "8a1e69a3-acf7-4483-9029-a7bc24e9799f",
    "cr_vendeur": "Bonjour Monsieur Damien Lepinay...",
    "cr_interne": null,
    "derniere_visite_at": "2026-02-17T18:59:46.307088+00:00"
  }
]
```

**Erreurs** : 503, 500

---

### GET /api/mvp2/acquereur/:id

Détail d'un acquéreur avec historique des visites et actions.

**Paramètres (path)** :
| Param | Description |
|-------|--------------|
| `id` | UUID de l'acquéreur |

**Exemple** :
```http
GET /api/mvp2/acquereur/1ccdca87-3ba6-4aff-806a-54d7d8482013
```

**Réponse 200** :
```json
{
  "acquereur": {
    "id": "1ccdca87-3ba6-4aff-806a-54d7d8482013",
    "nom": "Thomas Dupont",
    "email": "damienlepinay2025@outlook.com",
    "telephone": null,
    "intention_score": 8,
    "derniere_visite_id": "8a1e69a3-acf7-4483-9029-a7bc24e9799f",
    "nombre_visites": 1,
    "created_at": "...",
    "updated_at": "..."
  },
  "historique_visites": [
    {
      "id": "8a1e69a3-acf7-4483-9029-a7bc24e9799f",
      "status": "DONE",
      "output_vendor": "...",
      "created_at": "2026-02-17T18:59:46.307088+00:00"
    }
  ],
  "actions": [
    {
      "id": "43286ef2-b928-4419-82e5-89883a7d79b5",
      "type": "relance_prix",
      "type_action": "relance_prix",
      "statut": "a_faire",
      "date_prevue": "2026-02-20T12:09:52.88+00:00"
    }
  ]
}
```

**Erreurs** : 404 (acquéreur introuvable), 503, 500

---

### GET /api/mvp2/bien/:id

Détail d'un bien et liste des dossiers AB liés (acquéreurs dont la dernière visite concerne ce bien).

**Paramètres (path)** :
| Param | Description |
|-------|--------------|
| `id` | UUID du bien |

**Exemple** :
```http
GET /api/mvp2/bien/b1ef766f-6c85-43fd-8a2b-6f3df9820ef8
```

**Réponse 200** :
```json
{
  "bien": {
    "id": "b1ef766f-6c85-43fd-8a2b-6f3df9820ef8",
    "adresse": "146 Boulevard Vincent Auriol",
    "created_at": "..."
  },
  "dossiers_ab": [
    {
      "acquereur_id": "1ccdca87-3ba6-4aff-806a-54d7d8482013",
      "acquereur_nom": "Thomas Dupont",
      "acquereur_email": "damienlepinay2025@outlook.com",
      "intention_score": 8
    }
  ]
}
```

**Erreurs** : 404 (bien introuvable), 503, 500

---

### GET /api/mvp2/actions

Liste des actions à faire (statut `a_faire` ou `pending`), dont `date_prevue` ≤ date fournie. Chaque action inclut `acquereur`, `bien`, `job`.

**Paramètres (query, optionnels)** :
| Param | Type | Défaut | Description |
|-------|------|--------|-------------|
| `date` | string | aujourd'hui | Date max (YYYY-MM-DD) — actions dont date_prevue ≤ cette date |

**Exemple** :
```http
GET /api/mvp2/actions
GET /api/mvp2/actions?date=2026-02-20
```

**Réponse 200** :
```json
[
  {
    "id": "43286ef2-b928-4419-82e5-89883a7d79b5",
    "job_id": "8a1e69a3-acf7-4483-9029-a7bc24e9799f",
    "acquereur_id": "1ccdca87-3ba6-4aff-806a-54d7d8482013",
    "bien_id": "b1ef766f-6c85-43fd-8a2b-6f3df9820ef8",
    "type": "relance_prix",
    "type_action": "relance_prix",
    "delai": "J+2",
    "date_prevue": "2026-02-20T12:09:52.88+00:00",
    "priorite": "haute",
    "statut": "a_faire",
    "argumentaire": "Relance test après visite",
    "objet_email_suggere": "Suite à notre visite",
    "acquereur": {
      "nom": "Thomas Dupont",
      "email": "damienlepinay2025@outlook.com",
      "telephone": null,
      "intention_score": 8
    },
    "bien": { "adresse": "146 Boulevard Vincent Auriol" },
    "job": {
      "output_vendor": "Bonjour Monsieur Damien Lepinay...",
      "created_at": "2026-02-17T18:59:46.307088+00:00"
    }
  }
]
```

**Erreurs** : 503, 500

---

### GET /api/mvp2/acquereur/:id/score-history

Historique des recalculs du score d'intention (nécessite la migration `docs/SCORE_EVOLUTIF.sql`).

**Exemple** :
```http
GET /api/mvp2/acquereur/1ccdca87-3ba6-4aff-806a-54d7d8482013/score-history
```

**Réponse 200** :
```json
[
  {
    "date": "2026-02-18T14:30:00.000Z",
    "score": 8,
    "raison_changement": "base=8, visites_7j=1, jours=1"
  }
]
```

**Erreurs** : 503, 500 — retourne `[]` si la table n'existe pas.

---

### PATCH /api/mvp2/action/:id

Met à jour une action (statut et/ou date_prevue). Si `statut` → `fait`, crée automatiquement une action J+7.

**Paramètres (path)** :
| Param | Description |
|-------|-------------|
| `id` | UUID de l'action |

**Body (JSON)** :
| Champ | Type | Requis | Description |
|-------|------|--------|--------------|
| `statut` | string | non | `a_faire` \| `fait` \| `ignoree` |
| `date_prevue` | string \| null | non | ISO8601 ou null |

Au moins `statut` ou `date_prevue` requis.

**Exemple** :
```http
PATCH /api/mvp2/action/43286ef2-b928-4419-82e5-89883a7d79b5
Content-Type: application/json

{"statut": "fait"}
```

**Réponse 200** :
```json
{
  "success": true,
  "action": {
    ...
  },
  "nouvelle_action": {
    "id": "...",
    "acquereur_id": "...",
    "date_prevue": "2026-02-25T...",
    "statut": "a_faire",
    "delai": "J+7"
  }
}
```
*(`nouvelle_action` présent uniquement si statut passé à `fait`)*

Réponse sans auto-relance :
```json
{
  "success": true,
  "action": {
    "id": "43286ef2-b928-4419-82e5-89883a7d79b5",
    "statut": "fait",
    "updated_at": "2026-02-18T14:22:00.000Z"
  }
}
```

**Erreurs** :
- 400 : Statut invalide, ou aucune modification fournie
- 404 : Action introuvable
- 503, 500

---

### POST /api/mvp2/backfill-acquereur-ids

Lie les jobs DONE aux acquéreurs existants (à exécuter une fois après migration).

**Paramètres** : aucun

**Exemple** :
```http
POST /api/mvp2/backfill-acquereur-ids
```

**Réponse 200** :
```json
{
  "ok": true,
  "updated": 1,
  "total": 1
}
```

**Erreurs** : 503, 500

---

### POST /api/mvp2/seed-action

Crée une action de test à partir du premier job DONE qui a un acquereur_id.

**Paramètres** : aucun

**Exemple** :
```http
POST /api/mvp2/seed-action
```

**Réponse 200** :
```json
{
  "ok": true,
  "action": {
    "id": "43286ef2-b928-4419-82e5-89883a7d79b5",
    "acquereur_id": "1ccdca87-3ba6-4aff-806a-54d7d8482013",
    "bien_id": "b1ef766f-6c85-43fd-8a2b-6f3df9820ef8",
    "job_id": "8a1e69a3-acf7-4483-9029-a7bc24e9799f",
    "type": "relance_prix",
    "type_action": "relance_prix",
    "statut": "a_faire",
    "date_prevue": "2026-02-20T12:09:52.88+00:00"
  }
}
```

**Erreurs** :
- 404 : Pas de job DONE avec acquereur_id (faire backfill avant)
- 503, 500

---

## 3. Convention des réponses d'erreur

```json
{
  "error": "Message d'erreur explicite"
}
```

HTTP status : 400 (client), 404 (not found), 503 (service unavailable), 500 (serveur).

---

## 4. CORS

L'API autorise les requêtes cross-origin. Headers recommandés côté front :
- `Content-Type: application/json` pour POST/PATCH
- Pas d'authentification requise pour le MVP2
