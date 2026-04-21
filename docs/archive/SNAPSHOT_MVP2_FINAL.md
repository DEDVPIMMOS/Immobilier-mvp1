# Snapshot MVP2 — État final (MIGRATION FREEZE)

**Date** : Février 2025  
**Règle** : Ce document décrit l'existant. Aucune modification de schéma prévue.

---

## 1. SQL FINAL APPLIQUÉ

### Prérequis (exécuter avant si manquant)
Le schéma de base `agencies`, `users`, `jobs`, `acquereurs` doit exister. Voir `docs/schema_dump.sql`.

### Migration MVP2 (`MIGRATION_MVP2_TOUT_EN_UN.sql`)

```sql
-- 1. Table biens
CREATE TABLE IF NOT EXISTS biens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID REFERENCES agencies(id),
  adresse TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_biens_adresse ON biens(LOWER(TRIM(adresse)));

-- 2. Colonnes jobs
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS bien_id UUID REFERENCES biens(id);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS acquereur_id UUID REFERENCES acquereurs(id);
CREATE INDEX IF NOT EXISTS idx_jobs_bien_id ON jobs(bien_id);
CREATE INDEX IF NOT EXISTS idx_jobs_acquereur_id ON jobs(acquereur_id);

-- 3. Table actions_suivi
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

-- 4. UNIQUE acquereurs.email
CREATE UNIQUE INDEX IF NOT EXISTS idx_acquereurs_email_unique ON acquereurs(email) WHERE email IS NOT NULL;

-- 5. Vue dossiers_ab
DROP VIEW IF EXISTS dossiers_ab CASCADE;
CREATE VIEW dossiers_ab AS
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

-- 6. Vue dashboard_priorites
DROP VIEW IF EXISTS dashboard_priorites CASCADE;
CREATE VIEW dashboard_priorites AS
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

**Objets créés** : table `biens`, table `actions_suivi`, colonnes `jobs.bien_id`, `jobs.acquereur_id`, index, vues `dossiers_ab`, `dashboard_priorites`.

---

## 2. INVENTAIRE DB POST-MIGRATION

### Tables (MVP2)

| Table | PK | Colonnes clés | FK |
|-------|-----|---------------|-----|
| **jobs** | id | status, bien_id, acquereur_id, input_meta_json, structured_output | bien_id→biens, acquereur_id→acquereurs |
| **acquereurs** | id | email, telephone, nom, derniere_visite_id, intention_score | derniere_visite_id→jobs |
| **biens** | id | adresse | agency_id→agencies |
| **actions_suivi** | id | acquereur_id, bien_id, job_id, date_prevue, statut | acquereur_id→acquereurs, bien_id→biens, job_id→jobs |

### Views

| Vue | Dépendances | Colonnes exposées |
|-----|-------------|-------------------|
| **dossiers_ab** | acquereurs, jobs, biens | acquereur_id, acquereur_nom, acquereur_email, acquereur_telephone, intention_score, bien_id, bien_adresse, dernier_job_id, cr_vendeur, cr_interne, derniere_visite_at |
| **dashboard_priorites** | acquereurs, jobs, biens | acquereur_id, acquereur_nom, email, intention_score, bien_id, adresse, date_visite, phrase_cle, priorite_visuelle |

### RPC / Functions
**Aucune.** Aucune fonction PostgreSQL n'est exposée. MVP1 utilise le client Supabase (select, insert, update) et des routes REST. Pour MVP2 : pas de RPC à consommer — utiliser les vues (dossiers_ab, dashboard_priorites) ou les tables via `supabase.from('nom')`.

### Triggers
**Aucun.**

### RLS
- **Backend** : utilise `SUPABASE_SERVICE_ROLE_KEY` → bypass RLS.
- **RLS** : à vérifier dans Supabase Dashboard (probablement OFF ou policies permissives sur public). Le backend ne dépend pas du RLS.

---

## 3. CONTRATS RPC (indispensable)

**Aucune RPC PostgreSQL n'existe.** MVP1 n'utilise pas `.rpc()`. Consommation via REST API ou client Supabase direct.

### Équivalents (ce que MVP2 utilise à la place)

| Besoin | Méthode | Signature / Endpoint |
|--------|---------|----------------------|
| Liste acquéreurs | GET /api/acquereurs | Aucun param. Retour: `Array<dossiers_ab>` |
| Équivalent rpc_liste_acquereurs | Supabase direct | `from('dossiers_ab').select('*').order('derniere_visite_at', { ascending: false })` |
| Équivalent rpc_liste_biens | Supabase direct | `from('biens').select('*')` |
| Équivalent rpc_fiche_bien(bien_id) | Supabase direct | `from('biens').select('*').eq('id', bien_id).single()` |
| Équivalent rpc_dossier_ab | Vue dossiers_ab | `from('dossiers_ab').select('*').eq('acquereur_id', X)` puis filtrer par bien_id côté client |
| Équivalent rpc_actions_du_jour | Supabase direct | `from('actions_suivi').select('*').lte('date_prevue', today).gte('date_prevue', today)` — table souvent vide |
| Détail job | GET /api/job?job_id=UUID | Retour: objet job complet |

---

## 4. RÈGLES DE LIAISON (VÉRITÉ TERRAIN)

### Job ↔ Acquéreur
- **Liaison** : FK `jobs.acquereur_id` → `acquereurs.id`
- **Remplissage** : `upsertAcquereurFromJob()` après DONE, si `input_meta_json.acquereur_contact` ou `acquereur_email` non vide
- **Normalisation contact** : si chaîne contient `@` → `email`, sinon → `telephone`. Un seul des deux renseigné par acquéreur.

### Job ↔ Bien
- **Liaison** : FK `jobs.bien_id` → `biens.id`
- **Remplissage** : `linkBienToJob()` après DONE, depuis `input_meta_json.adresse`
- **Normalisation adresse** : `TRIM(adresse)` uniquement. Recherche par égalité exacte. Pas de lowercase ni normalisation avancée.

### Dossier AB
- **Existe comme** : vue `dossiers_ab` (pas de table)
- **Clé** : `(acquereur_id, dernier_job_id)` — une ligne par acquéreur, avec son dernier job
- **Visites multiples** : la vue ne garde que `derniere_visite_id`. Pour l’historique complet, utiliser `jobs WHERE acquereur_id = X`.

---

## 5. EXEMPLES JSON RÉELS

### Job DONE (ligne jobs)
```json
{
  "id": "78b4115d-10a2-4d00-8578-d4d195689d2e",
  "status": "DONE",
  "audio_url": "https://xxx.supabase.co/storage/v1/object/public/audio/uuid_original.mp3",
  "audio_duration_sec": 1842.5,
  "input_meta_json": {
    "nom_proprietaire": "Martin",
    "adresse": "12 rue de la Paix, 75012 Paris",
    "nom_acquereur": "Thomas et Julie Bernard",
    "acquereur_contact": "thomas@email.com",
    "acquereur_email": "thomas@email.com",
    "situation_familiale": "Couple, 2 enfants",
    "email_proprietaire": "proprio@email.com",
    "agent_signature": "Damien Lepinay",
    "mode": "visite"
  },
  "transcript_raw": "...",
  "transcript_clean": "...",
  "output_vendor": "Bonjour M. Martin...",
  "output_internal": "Résumé opérationnel...",
  "structured_output": {
    "acquereur_email": "thomas@email.com",
    "bien_adresse": "12 rue de la Paix, 75012 Paris",
    "profil_acheteur": { "type": "agrandissement", "situation": "proprietaire_vendeur" },
    "analyse_decision": { "intention_score": 8, "confidence_level": "solide" },
    "contraintes": { "dealbreakers": [], "objections_negociables": [] },
    "accroches_relance": { "points_forts": [], "verbatim_decisif": null },
    "action_immediate": { "type": "relance", "delai": "J+3", "argumentaire": "..." }
  },
  "bien_id": "a1b2c3d4-...",
  "acquereur_id": "e5f6g7h8-...",
  "agent_status": "GENERATED",
  "created_at": "2025-02-07T14:30:00.000Z"
}
```

### Acquéreur complet
```json
{
  "id": "e5f6g7h8-...",
  "email": "thomas@email.com",
  "telephone": null,
  "nom": "Thomas et Julie Bernard",
  "intention_score": 8,
  "confidence_level": "solide",
  "statut_suivi": "en_suivi",
  "derniere_visite_id": "78b4115d-10a2-4d00-8578-d4d195689d2e",
  "nombre_visites": 1,
  "date_prochaine_relance": "2025-02-10T00:00:00.000Z",
  "action_suggeree": "Relancer sur simulation financement",
  "dealbreakers": [],
  "objections": [],
  "points_forts": [],
  "priorites": [],
  "created_at": "2025-02-07T14:35:00.000Z",
  "updated_at": "2025-02-07T14:35:00.000Z"
}
```

### Ligne actions_suivi (exemple — table vide par défaut, pas de remplissage auto)
```json
{
  "id": "f9g0h1i2-...",
  "acquereur_id": "e5f6g7h8-...",
  "bien_id": "a1b2c3d4-...",
  "job_id": "78b4115d-10a2-4d00-8578-d4d195689d2e",
  "type_action": "relance_prix",
  "delai": "J+3",
  "date_prevue": "2025-02-10T00:00:00.000Z",
  "priorite": "normale",
  "statut": "a_faire",
  "argumentaire": "Proposer visite complémentaire",
  "objet_email_suggere": null,
  "created_at": "2025-02-07T14:40:00.000Z",
  "updated_at": "2025-02-07T14:40:00.000Z"
}
```

### Ligne dossiers_ab (vue)
```json
{
  "acquereur_id": "e5f6g7h8-...",
  "acquereur_nom": "Thomas et Julie Bernard",
  "acquereur_email": "thomas@email.com",
  "acquereur_telephone": null,
  "intention_score": 8,
  "date_prochaine_relance": "2025-02-10T00:00:00.000Z",
  "action_suggeree": "Relancer sur simulation financement",
  "bien_id": "a1b2c3d4-...",
  "bien_adresse": "12 rue de la Paix, 75012 Paris",
  "dernier_job_id": "78b4115d-10a2-4d00-8578-d4d195689d2e",
  "cr_vendeur": "Bonjour M. Martin...",
  "cr_interne": "Résumé opérationnel...",
  "derniere_visite_at": "2025-02-07T14:30:00.000Z"
}
```

### Fiche bien (équivalent rpc_fiche_bien)
```json
{
  "id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "agency_id": null,
  "adresse": "12 rue de la Paix, 75012 Paris",
  "created_at": "2025-02-07T14:28:00.000Z"
}
```

---

## 6. CE QUE MVP2 PEUT CONSOMMER MAINTENANT

1. **Liste acquéreurs + dernier bien** : `dossiers_ab` (ou `/api/acquereurs`)
2. **Tri par priorité** : `dashboard_priorites` (priorite_visuelle Chaud/Tiède/Froid)
3. **Détail job** : `jobs` via `GET /api/job` ou `supabase.from('jobs').select().eq('id', jobId)`
4. **Historique visites d’un acquéreur** : `jobs WHERE acquereur_id = X`
5. **Liste biens** : `biens`
6. **Actions de suivi** : `actions_suivi` (table vide par défaut, à remplir manuellement ou par un futur job)
7. **Liaison Job↔Acquéreur** : `jobs.acquereur_id`
8. **Liaison Job↔Bien** : `jobs.bien_id`
9. **CR vendeur/interne** : `jobs.output_vendor`, `jobs.output_internal` (ou versions éditées)
10. **Structured_output** : `jobs.structured_output` (action_immediate, profil_acheteur, etc.)

**Limites** :
- `actions_suivi` n’est pas rempli par le pipeline ; les actions viennent aujourd’hui de `structured_output.action_immediate` et `acquereurs.date_prochaine_relance`.
- `dossiers_ab` ne retourne que les acquéreurs avec `derniere_visite_id` non NULL.
