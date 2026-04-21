-- ============================================================
-- SYSTÈME D'AUTHENTIFICATION — Agents
-- Exécuter dans Supabase SQL Editor
-- Permet multi-agents : chaque agent voit uniquement ses données
-- ============================================================

-- 1. Table agents (utilisateurs / agents immobiliers)
CREATE TABLE IF NOT EXISTS agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  nom TEXT,
  telephone TEXT,
  agence_nom TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agents_email ON agents(email);

COMMENT ON TABLE agents IS 'Agents immobiliers — authentification email/password';

-- 2. Ajouter agent_id aux tables existantes
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS agent_id UUID REFERENCES agents(id);
ALTER TABLE acquereurs ADD COLUMN IF NOT EXISTS agent_id UUID REFERENCES agents(id);
ALTER TABLE biens ADD COLUMN IF NOT EXISTS agent_id UUID REFERENCES agents(id);
ALTER TABLE actions_suivi ADD COLUMN IF NOT EXISTS agent_id UUID REFERENCES agents(id);

-- 3. Index pour performance (filtrage par agent)
CREATE INDEX IF NOT EXISTS idx_jobs_agent ON jobs(agent_id);
CREATE INDEX IF NOT EXISTS idx_acquereurs_agent ON acquereurs(agent_id);
CREATE INDEX IF NOT EXISTS idx_biens_agent ON biens(agent_id);
CREATE INDEX IF NOT EXISTS idx_actions_suivi_agent ON actions_suivi(agent_id);

-- 4. Re créer la vue dossiers_ab avec agent_id (pour filtrage)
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
  a.agent_id,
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

COMMENT ON VIEW dossiers_ab IS 'Dossiers Acquereur-Bien + agent_id pour filtrage multi-agents';

-- 5. Migration des données existantes (optionnel)
-- Attribuer toutes les données sans agent à un agent "par défaut".
-- À exécuter APRÈS avoir créé le premier agent via POST /api/auth/register.
-- Remplacer 'UUID_DU_PREMIER_AGENT' par l'id réel.
/*
UPDATE jobs SET agent_id = 'UUID_DU_PREMIER_AGENT' WHERE agent_id IS NULL;
UPDATE acquereurs SET agent_id = 'UUID_DU_PREMIER_AGENT' WHERE agent_id IS NULL;
UPDATE biens SET agent_id = 'UUID_DU_PREMIER_AGENT' WHERE agent_id IS NULL;
UPDATE actions_suivi SET agent_id = 'UUID_DU_PREMIER_AGENT' WHERE agent_id IS NULL;
*/

-- 6. RLS (Row Level Security) — défense en profondeur
-- Note : le backend utilise service_role qui bypass RLS.
-- RLS protège l'accès direct via clé anon (frontend Supabase).
-- Pour que RLS fonctionne, le frontend doit passer app.agent_id via set_config.
-- Pour l'instant, le backend filtre côté API ; RLS peut être activé plus tard.

-- ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;
-- CREATE POLICY agent_jobs ON jobs FOR ALL USING (agent_id = current_setting('app.agent_id', true)::uuid OR agent_id IS NULL);
-- (idem acquereurs, biens, actions_suivi selon besoin)
