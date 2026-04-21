# Guide Migration MVP2 — Étape par étape

Suivez ce guide dans l’ordre. Chaque étape est indépendante et vérifiable.

---

## Étape 0 — Vérifier ce qui existe déjà

**Où :** Supabase Dashboard → Table Editor + SQL Editor

### 0.1 Tables à vérifier

| Table    | Colonnes importantes | Comment vérifier |
|----------|----------------------|------------------|
| `biens`  | id, adresse          | Table Editor → biens |
| `jobs`   | bien_id, acquereur_id | Table Editor → jobs → colonnes |
| `acquereurs` | email, nom, telephone | Table Editor → acquereurs |
| `actions_suivi` | acquereur_id, bien_id, job_id, date_prevue | Table Editor → actions_suivi |

**Si une table ou colonne manque** → exécuter le SQL de l’étape concernée.

---

## Étape 1 — Table `biens` et colonnes `jobs`

**Où :** Supabase → SQL Editor → New query

**Ce que fait ce script :** Crée la table `biens` et ajoute `bien_id` et `acquereur_id` sur `jobs` si elles n’existent pas.

```sql
-- Table biens
CREATE TABLE IF NOT EXISTS biens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID REFERENCES agencies(id),
  adresse TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_biens_adresse ON biens(LOWER(TRIM(adresse)));

-- Colonnes jobs
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS bien_id UUID REFERENCES biens(id);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS acquereur_id UUID REFERENCES acquereurs(id);

CREATE INDEX IF NOT EXISTS idx_jobs_bien_id ON jobs(bien_id);
CREATE INDEX IF NOT EXISTS idx_jobs_acquereur_id ON jobs(acquereur_id);
```

**Action :** Coller, cliquer **Run**.

**Vérification :** Table Editor → `jobs` → vérifier colonnes `bien_id` et `acquereur_id`.

---

## Étape 2 — Table `actions_suivi`

**Où :** Supabase → SQL Editor

**Si `actions_suivi` existe déjà** (avec `date_prevue`, `priorite`) → passer à l’étape 3.

**Si elle n’existe pas :**

```sql
CREATE TABLE IF NOT EXISTS actions_suivi (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  acquereur_id UUID NOT NULL REFERENCES acquereurs(id),
  bien_id UUID REFERENCES biens(id),
  job_id UUID REFERENCES jobs(id),
  type_action TEXT,
  delai TEXT,
  date_prevue TIMESTAMPTZ,
  priorite TEXT DEFAULT 'normale',
  statut TEXT DEFAULT 'a_faire',
  argumentaire TEXT,
  objet_email_suggere TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_actions_suivi_acquereur ON actions_suivi(acquereur_id);
CREATE INDEX IF NOT EXISTS idx_actions_suivi_date_prevue ON actions_suivi(date_prevue) WHERE date_prevue IS NOT NULL;
```

---

## Étape 3 — Contrainte UNIQUE sur `acquereurs.email`

**Où :** Supabase → SQL Editor

**Pourquoi :** Nécessaire si tu utilises un trigger avec `ON CONFLICT (email)`.

**Vérifier :**
```sql
SELECT indexname, indexdef 
FROM pg_indexes 
WHERE tablename = 'acquereurs' AND indexdef LIKE '%email%';
```

**Si aucun résultat ou pas de UNIQUE :**
```sql
CREATE UNIQUE INDEX IF NOT EXISTS idx_acquereurs_email_unique ON acquereurs(email) WHERE email IS NOT NULL;
```

**Attention :** `email` peut être NULL (si on utilise `telephone`). L’index partiel `WHERE email IS NOT NULL` évite les conflits sur les NULL.

---

## Étape 4 — Vue `dossiers_ab`

**Où :** Supabase → SQL Editor

```sql
CREATE OR REPLACE VIEW dossiers_ab AS
SELECT
  a.id AS acquereur_id,
  a.nom AS acquereur_nom,
  a.email AS acquereur_email,
  a.telephone AS acquereur_telephone,
  a.intention_score,
  a.date_prochaine_relance,
  a.action_suggeree,
  b.id AS bien_id,
  b.adresse AS bien_adresse,
  j.id AS dernier_job_id,
  j.output_vendor AS cr_vendeur,
  j.output_internal AS cr_interne,
  j.created_at AS derniere_visite_at
FROM acquereurs a
LEFT JOIN jobs j ON j.id = a.derniere_visite_id
LEFT JOIN biens b ON b.id = j.bien_id
WHERE a.derniere_visite_id IS NOT NULL;
```

**Vérification :**
```sql
SELECT * FROM dossiers_ab LIMIT 5;
```

---

## Étape 5 — Vue `dashboard_priorites` (si pas déjà faite)

**Où :** Supabase → SQL Editor

**Si tu l’as déjà créée** → passer à l’étape 6.

```sql
CREATE OR REPLACE VIEW dashboard_priorites AS
SELECT 
  a.id AS acquereur_id,
  a.nom AS acquereur_nom,
  a.email,
  a.intention_score,
  a.derniere_visite_id,
  j.bien_id,
  b.adresse,
  j.created_at AS date_visite,
  j.structured_output->'accroches_relance'->>'verbatim_decisif' AS phrase_cle,
  CASE 
    WHEN a.intention_score >= 8 THEN 'Chaud'
    WHEN a.intention_score >= 5 THEN 'Tiede'
    ELSE 'Froid'
  END AS priorite_visuelle
FROM acquereurs a
LEFT JOIN jobs j ON j.id = a.derniere_visite_id
LEFT JOIN biens b ON b.id = j.bien_id
WHERE j.status = 'DONE';
```

---

## Étape 6 — Code Node.js (déjà fait)

Le fichier `server.js` contient déjà :
- `linkBienToJob()` — crée ou trouve le bien par adresse et met à jour `jobs.bien_id`
- `upsertAcquereurFromJob()` — enrichi avec `nom` et met à jour `jobs.acquereur_id`
- Appels après DONE en mode visite et dictée

**Aucune action à faire côté code.**

---

## Étape 7 — Test

### 7.1 Démarrer le serveur

```bash
cd "/Users/joachim/immoilier mvp 1"
npm start
```

### 7.2 Uploader une visite

1. Aller sur `http://localhost:3000/upload`
2. Remplir : nom propriétaire, adresse, contact acquéreur (email)
3. Joindre un fichier audio court (ou long)
4. Cliquer sur « Générer le compte-rendu »

### 7.3 Vérifier dans Supabase

1. **Table `jobs`**  
   Chercher le job le plus récent et vérifier : `bien_id` et `acquereur_id` non vides.

2. **Table `biens`**  
   Un enregistrement avec l’adresse saisie.

3. **Table `acquereurs`**  
   Un enregistrement avec l’email saisi et le `nom` si tu as renseigné « Nom des acquéreurs ».

4. **Vue `dossiers_ab`**  
   ```sql
   SELECT * FROM dossiers_ab;
   ```
   Tu dois voir les lignes avec bien_id et acquereur_id renseignés.

---

## Récapitulatif

| Étape | Action                                   | Où        |
|-------|------------------------------------------|-----------|
| 0     | Vérifier tables / colonnes               | Supabase  |
| 1     | Créer `biens` + colonnes sur `jobs`      | SQL Editor|
| 2     | Créer `actions_suivi` (si besoin)        | SQL Editor|
| 3     | UNIQUE sur `acquereurs.email`            | SQL Editor|
| 4     | Créer vue `dossiers_ab`                  | SQL Editor|
| 5     | Créer vue `dashboard_priorites` (si besoin) | SQL Editor|
| 6     | Code Node.js                             | Déjà fait |
| 7     | Test upload                              | Localhost |

---

## En cas d’erreur

| Erreur                              | À faire |
|-------------------------------------|---------|
| « column bien_id does not exist »   | Exécuter l’étape 1 |
| « relation biens does not exist »   | Exécuter l’étape 1 |
| « duplicate key » sur acquereurs    | Vérifier UNIQUE sur email (étape 3) |
| `linkBienToJob` dans les logs       | Normal, erreur non bloquante |
| Vue vide                            | Vérifier que des jobs sont en DONE avec adresse |
