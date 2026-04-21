# Migration MVP2 — Checklist 5 min

## Étape 1 : SQL (Supabase)

1. Ouvre **Supabase Dashboard** → **SQL Editor** → **New query**
2. Copie-colle le contenu de **`MIGRATION_MVP2_TOUT_EN_UN.sql`**
3. Clique **Run**
4. Si erreur "relation agencies does not exist" → ton projet n'a pas la table agencies. Dis-le et on adaptera.

## Étape 2 : Vérification

Dans **Table Editor** :
- `biens` existe
- `jobs` a les colonnes `bien_id` et `acquereur_id`
- `actions_suivi` existe
- Vues `dossiers_ab` et `dashboard_priorites` (SQL Editor → Views)

## Étape 3 : Test upload

1. `npm start`
2. Va sur `/upload`
3. Importe un audio court (ou dicte 30 sec)
4. Remplis **tous** les champs, notamment **Contact acquéreur** (email ou téléphone)
5. Clique **Lancer l'analyse**
6. Attends la redirection vers `/job/xxx`

## Étape 4 : Vérifier dans Supabase

```sql
SELECT id, bien_id, acquereur_id, input_meta_json->>'acquereur_contact' AS contact
FROM jobs
ORDER BY created_at DESC
LIMIT 3;
```

Tu dois voir `bien_id` et `acquereur_id` non NULL sur le dernier job.

## Si acquereur_id reste NULL

- Regarde les logs serveur : `[UPSERT acquéreur]` — tu vois "pas de contact" ou une erreur ?
- Vérifie que **Contact acquéreur** est bien rempli dans le formulaire
- Vérifie `.env` : `SUPABASE_SERVICE_ROLE_KEY` est défini
