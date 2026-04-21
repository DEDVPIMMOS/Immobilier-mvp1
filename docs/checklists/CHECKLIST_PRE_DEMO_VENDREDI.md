# Checklist pré-démo — Vendredi

## Avant la démo

- [ ] Serveur démarré : `npm start` (port 3000)
- [ ] Supabase connecté (`.env` avec `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`)
- [ ] Au moins 1 job DONE avec `acquereur_id` renseigné (sinon : backfill)
- [ ] Au moins 1 action de test (sinon : seed-action)

**Préparation rapide** (backfill + seed en 1 coup) :
```bash
chmod +x scripts/demo-prep.sh && ./scripts/demo-prep.sh
```

---

## Endpoints à tester en live (exemples curl)

### 1. Stats KPI (impact visuel)
```bash
curl "http://localhost:3000/api/mvp2/stats"
```
**Réponse attendue :** `acquereurs.chauds`, `tiedes`, `froids`, `actions.relances_du_jour`, `biens.total`

### 2. Actions du jour
```bash
# Avec la date d'aujourd'hui ou de l'action
curl "http://localhost:3000/api/mvp2/actions?date=2026-02-20"
```
**Réponse attendue :** liste d'actions avec acquereur, bien, job

### 3. Liste acquéreurs
```bash
curl "http://localhost:3000/api/mvp2/acquereurs"
```

### 4. Marquer une action comme faite
```bash
curl -X PATCH "http://localhost:3000/api/mvp2/action/ID_ACTION" \
  -H "Content-Type: application/json" \
  -d '{"statut":"fait"}'
```
*(Remplacer ID_ACTION par un id réel)*

---

## Flux à démontrer (ordre suggéré)

1. **Stats** → montrer les KPIs (chauds/tièdes/froids, relances)
2. **Actions** → liste des actions à faire, avec argumentaire
3. **Acquéreurs** → dossiers triés par intention
4. **Marquer fait** → PATCH pour montrer la mise à jour

---

## Points clés à mettre en avant

- **Automatisation** : job DONE → action créée automatiquement (`ensureInitialAction`)
- **Données structurées** : intention_score, priorité, argumentaire issu du LLM
- **KPI agence** : vue synthétique chaud/tiède/froid

---

## Plan B si quelque chose plante

| Problème | Action |
|----------|--------|
| Stats vide / 404 | Redémarrer le serveur, revérifier `.env` |
| Pas d'actions | `curl -X POST http://localhost:3000/api/mvp2/seed-action` |
| Pas d'acquéreurs liés | `curl -X POST http://localhost:3000/api/mvp2/backfill-acquereur-ids` |
| Erreur Supabase | Vérifier clés, connexion projet Supabase |
| Diagnostic complet | `curl http://localhost:3000/api/mvp2/diagnostic` |

---

## Rappel : Travailleur A = Backend

Le dashboard frontend (onglets, UI) est géré par le Travailleur B. Cette checklist couvre uniquement la partie API / données.
