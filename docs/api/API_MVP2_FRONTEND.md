# API MVP2 — Documentation Frontend

**Base URL** : `https://immobilier-mvp2-production-production.up.railway.app`  
**Format** : JSON

---

## 1. Health check

| Méthode | URL | Description |
|---------|-----|-------------|
| GET | `/health` | Santé système (DB, services) |

**Réponse 200 :**
```json
{
  "status": "ok",
  "timestamp": "2026-02-18T12:00:00.000Z",
  "version": "mvp2",
  "database": "connected",
  "services": { "supabase": true, "groq": true }
}
```

---

## 2. Stats KPI

| Méthode | URL | Description |
|---------|-----|-------------|
| GET | `/api/mvp2/stats?date=YYYY-MM-DD` | KPIs dashboard agence |

**Paramètres :**
- `date` (optionnel) : date de référence. Par défaut : aujourd’hui.

**Réponse 200 :**
```json
{
  "acquereurs": { "total": 5, "chauds": 2, "tiedes": 2, "froids": 1 },
  "biens": { "total": 3 },
  "actions": { "en_attente": 4, "relances_du_jour": 1 },
  "date_reference": "2026-02-18"
}
```

**Règles métier :** Chaud ≥8, Tiède 5–7, Froid &lt;5.

---

## 3. Actions du jour

| Méthode | URL | Description |
|---------|-----|-------------|
| GET | `/api/mvp2/actions?date=YYYY-MM-DD` | Actions à faire (statut `a_faire`, `date_prevue` ≤ jour) |

**Paramètres :**
- `date` : date limite. Les actions sans `date_prevue` ou avec `date_prevue` ≤ fin de jour sont incluses.

**Réponse 200 :**
```json
[
  {
    "id": "uuid",
    "acquereur_id": "uuid",
    "bien_id": "uuid",
    "job_id": "uuid",
    "type": "relance_prix",
    "type_action": "relance_prix",
    "delai": "J+2",
    "date_prevue": "2026-02-20T12:00:00.000Z",
    "priorite": "haute",
    "statut": "a_faire",
    "argumentaire": "Relance avec argumentaire...",
    "objet_email_suggere": "Suite visite - offre possible",
    "acquereur": {
      "nom": "Dupont",
      "email": "dupont@email.com",
      "telephone": "0612345678",
      "intention_score": 8
    },
    "bien": { "adresse": "12 rue de la Paix" },
    "job": {
      "output_vendor": "Bonjour...",
      "created_at": "2026-02-17T09:00:00.000Z"
    }
  }
]
```

---

## 4. Modifier une action

| Méthode | URL | Description |
|---------|-----|-------------|
| PATCH | `/api/mvp2/action/:id` | Mise à jour statut et/ou `date_prevue` |

**Body :**
```json
{
  "statut": "fait",
  "date_prevue": "2026-02-25T12:00:00.000Z"
}
```

- `statut` : `a_faire` | `fait` | `ignoree`
- `date_prevue` : ISO 8601 (optionnel)

**Comportement :** Si `statut` = `fait`, une nouvelle action J+7 est créée automatiquement.

**Réponse 200 :**
```json
{
  "success": true,
  "action": { "id": "...", "statut": "fait", ... },
  "nouvelle_action": { "id": "...", "date_prevue": "J+7", "statut": "a_faire", ... }
}
```

**Erreurs :** 400 si body invalide, 404 si action introuvable.

---

## 5. Liste acquéreurs

| Méthode | URL | Description |
|---------|-----|-------------|
| GET | `/api/mvp2/acquereurs` | Dossiers AB, triés par `intention_score` desc |

**Réponse 200 :**
```json
[
  {
    "acquereur_id": "uuid",
    "acquereur_nom": "Dupont",
    "acquereur_email": "dupont@email.com",
    "acquereur_telephone": "0612345678",
    "intention_score": 8,
    "date_prochaine_relance": "2026-02-20T12:00:00.000Z",
    "action_suggeree": "Relance prix",
    "bien_id": "uuid",
    "bien_adresse": "12 rue de la Paix",
    "dernier_job_id": "uuid",
    "cr_vendeur": "...",
    "cr_interne": "...",
    "derniere_visite_at": "2026-02-17T09:00:00.000Z"
  }
]
```

---

## 6. Détail acquéreur

| Méthode | URL | Description |
|---------|-----|-------------|
| GET | `/api/mvp2/acquereur/:id` | Fiche acquéreur complète |
| GET | `/api/mvp2/acquereur/:id/score-history` | Historique du score intention |

**Réponse 200 `/acquereur/:id` :**
```json
{
  "acquereur": {
    "id": "uuid",
    "nom": "Dupont",
    "email": "dupont@email.com",
    "intention_score": 8,
    "derniere_visite_id": "uuid",
    ...
  },
  "historique_visites": [ { "id": "...", "created_at": "...", ... } ],
  "actions": [ { "id": "...", "statut": "a_faire", ... } ]
}
```

**Réponse 200 `/acquereur/:id/score-history` :**
```json
[
  { "date": "2026-02-18T10:00:00.000Z", "score": 8, "raison_changement": "+1 visites récentes" },
  { "date": "2026-02-17T09:00:00.000Z", "score": 7, "raison_changement": "Base LLM" }
]
```

**Erreur 404** si acquéreur introuvable.

---

## 7. Détail bien

| Méthode | URL | Description |
|---------|-----|-------------|
| GET | `/api/mvp2/bien/:id` | Fiche bien + dossiers AB liés |

**Réponse 200 :**
```json
{
  "bien": { "id": "uuid", "adresse": "12 rue de la Paix" },
  "dossiers_ab": [ { "acquereur_id": "...", "acquereur_nom": "...", ... } ]
}
```

---

## 8. Endpoints utilitaires (admin/demo)

| Méthode | URL | Description |
|---------|-----|-------------|
| POST | `/api/mvp2/backfill-acquereur-ids` | Lie jobs DONE → acquéreurs |
| POST | `/api/mvp2/seed-action` | Crée une action de test |
| GET | `/api/mvp2/acquereurs/export` | Export CSV acquéreurs (téléchargement) |

**GET /api/mvp2/acquereurs/export** : Télécharge un CSV avec colonnes `Nom, Email, Telephone, Score, Derniere_visite, Bien_adresse`. Headers : `Content-Disposition: attachment; filename=acquereurs-YYYY-MM-DD.csv`.

---

## Codes HTTP

| Code | Signification |
|------|---------------|
| 200 | Succès |
| 400 | Requête invalide (body, paramètres) |
| 404 | Ressource introuvable |
| 500 | Erreur serveur |
| 503 | Supabase non configuré |

---

## Exemple fetch (JavaScript)

```javascript
const BASE = 'https://immobilier-mvp2-production-production.up.railway.app';

// Stats
const stats = await fetch(`${BASE}/api/mvp2/stats`).then(r => r.json());

// Marquer action fait
await fetch(`${BASE}/api/mvp2/action/${actionId}`, {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ statut: 'fait' })
}).then(r => r.json());
```
