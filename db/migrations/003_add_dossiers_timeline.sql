-- ============================================================
-- DOSSIERS AB + TIMELINE — Cœur du suivi MVP2
-- Exécuter dans Supabase SQL Editor
-- Une ligne par couple (acquéreur, bien) avec statut + timeline
-- ============================================================

-- 0. Nettoyage (si ré-exécution)
DROP VIEW IF EXISTS dossiers_ab CASCADE;
DROP TABLE IF EXISTS timeline_events CASCADE;
DROP TABLE IF EXISTS dossier_ab CASCADE;

-- 1. Table dossier_ab (une entrée par acquéreur×bien)
-- Remplace la logique "dernier job" par un suivi structuré
CREATE TABLE IF NOT EXISTS dossier_ab (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  acquereur_id UUID NOT NULL REFERENCES acquereurs(id) ON DELETE CASCADE,
  bien_id UUID NOT NULL REFERENCES biens(id) ON DELETE CASCADE,
  agent_id UUID REFERENCES agents(id),
  dernier_job_id UUID REFERENCES jobs(id),
  intention_score INT,
  statut TEXT DEFAULT 'Tiede', -- Chaud, Tiede, Froid, Perdu, Offre, Clos
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(acquereur_id, bien_id)
);

CREATE INDEX IF NOT EXISTS idx_dossier_ab_acquereur ON dossier_ab(acquereur_id);
CREATE INDEX IF NOT EXISTS idx_dossier_ab_bien ON dossier_ab(bien_id);
CREATE INDEX IF NOT EXISTS idx_dossier_ab_agent ON dossier_ab(agent_id);
CREATE INDEX IF NOT EXISTS idx_dossier_ab_statut ON dossier_ab(statut);

COMMENT ON TABLE dossier_ab IS 'Suivi structuré acquéreur×bien : intention, statut, timeline';

-- 2. Table timeline_events — événements du suivi "colis"
CREATE TABLE IF NOT EXISTS timeline_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dossier_ab_id UUID NOT NULL REFERENCES dossier_ab(id) ON DELETE CASCADE,
  type TEXT NOT NULL, -- visite, relance, reponse, contre_visite, offre, perdu
  date TIMESTAMPTZ DEFAULT NOW(),
  resultat TEXT, -- Intéressé, Hésite, Pas intéressé, Pas de réponse...
  note TEXT, -- 3-7 mots agent
  job_id UUID REFERENCES jobs(id),
  action_id UUID,
  agent_id UUID REFERENCES agents(id),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_timeline_events_dossier ON timeline_events(dossier_ab_id);
CREATE INDEX IF NOT EXISTS idx_timeline_events_date ON timeline_events(date DESC);

COMMENT ON TABLE timeline_events IS 'Timeline suivi : visite → relance → réponse → contre-visite → offre/perdu';

-- 3. Vue dossiers_ab — compatibilité API (même shape qu'avant)
-- Joint dossier_ab + acquereurs + biens + jobs pour colonnes attendues
CREATE VIEW dossiers_ab AS
SELECT
  d.id AS dossier_id,
  d.acquereur_id,
  a.nom AS acquereur_nom,
  a.email AS acquereur_email,
  a.telephone AS acquereur_telephone,
  d.intention_score,
  a.date_prochaine_relance,
  a.action_suggeree,
  d.agent_id,
  d.bien_id,
  b.adresse AS bien_adresse,
  d.dernier_job_id AS dernier_job_id,
  j.output_vendor AS cr_vendeur,
  j.output_internal AS cr_interne,
  j.created_at AS derniere_visite_at,
  d.statut
FROM dossier_ab d
JOIN acquereurs a ON a.id = d.acquereur_id
JOIN biens b ON b.id = d.bien_id
LEFT JOIN jobs j ON j.id = d.dernier_job_id;

COMMENT ON VIEW dossiers_ab IS 'Vue compat API : dossier_ab + acquereurs + biens + jobs';

-- 4. Migration données existantes : créer dossiers depuis jobs DONE
INSERT INTO dossier_ab (acquereur_id, bien_id, agent_id, dernier_job_id, intention_score, statut)
SELECT DISTINCT ON (j.acquereur_id, j.bien_id)
  j.acquereur_id,
  j.bien_id,
  j.agent_id,
  j.id,
  COALESCE(a.intention_score, 5),
  CASE
    WHEN COALESCE(a.intention_score, 5) >= 8 THEN 'Chaud'
    WHEN COALESCE(a.intention_score, 5) >= 5 THEN 'Tiede'
    ELSE 'Froid'
  END
FROM jobs j
JOIN acquereurs a ON a.id = j.acquereur_id
WHERE j.status = 'DONE' AND j.acquereur_id IS NOT NULL AND j.bien_id IS NOT NULL
ORDER BY j.acquereur_id, j.bien_id, j.created_at DESC
ON CONFLICT (acquereur_id, bien_id) DO UPDATE SET
  dernier_job_id = EXCLUDED.dernier_job_id,
  intention_score = EXCLUDED.intention_score,
  statut = EXCLUDED.statut,
  updated_at = NOW();

-- 5. Créer événements "visite" initiaux pour les dossiers existants
INSERT INTO timeline_events (dossier_ab_id, type, date, job_id, agent_id)
SELECT d.id, 'visite', j.created_at, j.id, d.agent_id
FROM dossier_ab d
JOIN jobs j ON j.id = d.dernier_job_id
WHERE NOT EXISTS (SELECT 1 FROM timeline_events te WHERE te.dossier_ab_id = d.id AND te.job_id = j.id);
