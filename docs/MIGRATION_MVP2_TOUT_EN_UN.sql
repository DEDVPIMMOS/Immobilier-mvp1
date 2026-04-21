-- ============================================================
-- MVP2 — MIGRATION COMPLÈTE (tout en un)
-- Copier-coller dans Supabase SQL Editor → Run
-- Si erreur "agencies does not exist" : execute d'abord docs/schema_dump.sql
-- ============================================================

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

-- 4. UNIQUE acquereurs.email (evite doublons)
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

-- Verif rapide (decommenter et run si besoin)
-- SELECT 'biens' AS t, count(*) FROM biens
-- UNION ALL SELECT 'jobs avec bien_id', count(*) FROM jobs WHERE bien_id IS NOT NULL
-- UNION ALL SELECT 'jobs avec acquereur_id', count(*) FROM jobs WHERE acquereur_id IS NOT NULL
-- UNION ALL SELECT 'dossiers_ab', count(*) FROM dossiers_ab;
