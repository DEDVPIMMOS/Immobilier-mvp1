-- ============================================================
-- MVP2 - Migration minimale (5 actions)
-- A executer dans Supabase SQL Editor
-- Sans accents pour eviter les erreurs de syntaxe
-- ============================================================

-- 1. Table biens
CREATE TABLE IF NOT EXISTS biens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID REFERENCES agencies(id),
  adresse TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_biens_adresse ON biens(LOWER(TRIM(adresse)));

-- 2. Colonnes jobs pour liaison
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS bien_id UUID REFERENCES biens(id);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS acquereur_id UUID REFERENCES acquereurs(id);

CREATE INDEX IF NOT EXISTS idx_jobs_bien_id ON jobs(bien_id);
CREATE INDEX IF NOT EXISTS idx_jobs_acquereur_id ON jobs(acquereur_id);

-- 3. Table actions_suivi (pour dashboard relances)
CREATE TABLE IF NOT EXISTS actions_suivi (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  acquereur_id UUID NOT NULL REFERENCES acquereurs(id),
  bien_id UUID REFERENCES biens(id),
  job_id UUID REFERENCES jobs(id),

  type_action TEXT, -- relance_prix, relance_alternative, visite_autre_bien, appel_direct, attendre
  delai TEXT,      -- J+1, J+2, J+7
  date_prevue TIMESTAMPTZ,
  priorite INTEGER DEFAULT 5,
  statut TEXT DEFAULT 'a_faire', -- a_faire, en_cours, fait, annule
  argumentaire TEXT,
  objet_email_suggere TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_actions_suivi_acquereur ON actions_suivi(acquereur_id);
CREATE INDEX IF NOT EXISTS idx_actions_suivi_date_prevue ON actions_suivi(date_prevue) WHERE date_prevue IS NOT NULL;

-- 4. Vue dossiers_ab (acquereur + bien + derniere visite)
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

COMMENT ON VIEW dossiers_ab IS 'Dossiers Acquereur-Bien : jointure acquereur + dernier job + bien';
