# Livrables MVP2 — Travailleur A (Backend/Data)

## Fichiers modifiés

- **server.js** : ensureInitialAction + calculatePriorite + endpoints MVP2 + health + auto-relance J+7 + webhook acquéreur chaud
- **docs/API_MVP2_FRONTEND.md** : Doc API pour Travailleur B
- **docs/SCORE_EVOLUTIF.sql** : Fonction + trigger + vue score évolutif (exécuter dans Supabase)

## Endpoints créés

| Méthode | Route | Description |
|---------|-------|-------------|
| (interne) | ensureInitialAction(jobId) | Appelé après DONE, crée 0 ou 1 action dans actions_suivi |
| GET | /api/mvp2/actions?date=YYYY-MM-DD | Actions à faire (statut=a_faire, date_prevue ≤ jour) avec acquereur, bien, job |
| PATCH | /api/mvp2/action/:id | Met à jour statut (fait/a_faire/ignoree) et/ou date_prevue |
| GET | /api/mvp2/acquereurs | Vue dossiers_ab, triée par intention_score desc |
| GET | /api/mvp2/acquereurs/export | Export CSV (Nom, Email, Telephone, Score, Derniere_visite, Bien_adresse) |
| GET | /api/mvp2/acquereur/:id | Acquéreur + historique_visites + actions |
| GET | /api/mvp2/bien/:id | Bien + dossiers_ab (acquéreurs dont dernière visite = ce bien) |
| GET | /api/mvp2/stats?date=YYYY-MM-DD | KPI dashboard : nb chauds/tièdes/froids, relances du jour, biens, actions en attente |
| GET | /api/mvp2/acquereur/:id/score-history | Historique score évolutif (après SCORE_EVOLUTIF.sql) |
| GET | /api/mvp2/analytics | Analytics : evolution_scores, taux_conversion, temps_moyen, top_biens |
| GET | /api/mvp2/tags | Liste tags (après ADD_TAGS_SYSTEM.sql) |
| GET | /api/mvp2/acquereur/:id/tags | Tags d'un acquéreur |
| POST | /api/mvp2/acquereur/:id/tags | Ajoute un tag (body: {tag_id}) |
| GET | /api/mvp2/priorites | 5 actions prioritaires (contact_urgent, risque_perte, opportunite...) |
| GET | /api/mvp2/predictions/:acquereur_id | Prédiction probabilité achat + délai |
| GET | /api/mvp2/recommendations/:acquereur_id | Top 3 biens recommandés pour l'acquéreur |

## Exemple de réponse GET /api/mvp2/actions

```json
[
  {
    "id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
    "type_action": "relance_prix",
    "delai": "J+2",
    "date_prevue": "2025-02-09T12:00:00.000Z",
    "priorite": "haute",
    "statut": "a_faire",
    "argumentaire": "Relance avec argumentaire prix marché comparables vendus",
    "objet_email_suggere": "Suite visite - offre possible",
    "created_at": "2025-02-07T10:30:00.000Z",
    "updated_at": "2025-02-07T10:30:00.000Z",
    "acquereur_id": "acq-uuid-xxx",
    "bien_id": "bien-uuid-yyy",
    "job_id": "job-uuid-zzz",
    "acquereur": {
      "nom": "Dupont",
      "email": "dupont@email.com",
      "telephone": "0612345678",
      "intention_score": 8
    },
    "bien": {
      "adresse": "12 rue de la Paix"
    },
    "job": {
      "output_vendor": "Bonjour Monsieur Martin,\n\nJe viens de finir la visite...",
      "created_at": "2025-02-07T09:15:00.000Z"
    }
  }
]
```

## Exemple PATCH /api/mvp2/action/:id

**Requête :**
```http
PATCH /api/mvp2/action/a1b2c3d4-e5f6-7890-abcd-ef1234567890
Content-Type: application/json
{"statut": "fait"}
```

**Réponse :**
```json
{
  "success": true,
  "action": {
    "id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
    "statut": "fait",
    "updated_at": "2025-02-07T14:22:00.000Z",
    ...
  }
}
```

## Exemple GET /api/mvp2/stats

**Réponse :**
```json
{
  "acquereurs": { "total": 3, "chauds": 1, "tiedes": 1, "froids": 1 },
  "biens": { "total": 2 },
  "actions": { "en_attente": 2, "relances_du_jour": 1 },
  "date_reference": "2026-02-20"
}
```

## Webhook acquéreur chaud

Si `WEBHOOK_URL` est défini (Slack, Discord, etc.) et que l'acquéreur a `intention_score >= 8`, un POST est envoyé :

```json
{
  "type": "acquereur_chaud",
  "acquereur": { "nom": "...", "email": "...", "telephone": "...", "score": 8 },
  "bien": { "adresse": "..." },
  "timestamp": "2026-02-18T12:00:00.000Z"
}
```

## Tests à effectuer

- [ ] Upload job DONE (visite avec acquereur_contact) → action créée dans actions_suivi
- [ ] GET /api/mvp2/actions?date=YYYY-MM-DD retourne actions avec acquereur, bien, job
- [ ] PATCH /api/mvp2/action/:id change statut (fait / a_faire / ignoree)
- [ ] GET /api/mvp2/acquereurs retourne dossiers_ab
- [ ] GET /api/mvp2/acquereur/:id retourne acquereur + historique_visites + actions
- [ ] GET /api/mvp2/stats retourne chauds/tièdes/froids, relances_du_jour, biens
