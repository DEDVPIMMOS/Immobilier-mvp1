-- ============================================================
-- DOSSIERS AB + TIMELINE — Fondations MVP2
-- Exécuter dans Supabase SQL Editor
-- Table dossiers_ab (acquéreur↔bien) + timeline_events + trigger
-- ============================================================

-- Nettoyage préalable (si migration précédente existe)
DROP TRIGGER IF EXISTS trigger_create_dossier_ab ON jobs;
DROP VIEW IF EXISTS dossiers_ab CASCADE;
DROP VIEW IF EXISTS dossiers_ab_enrichis CASCADE;
DROP TABLE IF EXISTS timeline_events CASCADE;
DROP TABLE IF EXISTS dossier_ab CASCADE;
DROP TABLE IF EXISTS dossiers_ab CASCADE;

-- 1. Table dossiers_ab — relation acquéreur ↔ bien
CREATE TABLE dossiers_ab (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  acquereur_id UUID NOT NULL REFERENCES acquereurs(id) ON DELETE CASCADE,
  bien_id UUID NOT NULL REFERENCES biens(id) ON DELETE CASCADE,
  agent_id UUID REFERENCES agents(id),
  dernier_job_id UUID REFERENCES jobs(id),
  intention_score INT CHECK (intention_score BETWEEN 1 AND 10),
  statut TEXT CHECK (statut IN ('nouveau', 'chaud', 'tiede', 'froid', 'contre_visite', 'offre', 'perdu', 'clos')) DEFAULT 'nouveau',
  points_forts TEXT[],
  points_faibles TEXT[],
  objections TEXT[],
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(acquereur_id, bien_id, agent_id)
);

CREATE INDEX idx_dossiers_ab_acquereur ON dossiers_ab(acquereur_id);
CREATE INDEX idx_dossiers_ab_bien ON dossiers_ab(bien_id);
CREATE INDEX idx_dossiers_ab_agent ON dossiers_ab(agent_id);
CREATE INDEX idx_dossiers_ab_statut ON dossiers_ab(statut);

COMMENT ON TABLE dossiers_ab IS 'Dossier acquéreur×bien : intention, statut, points forts/faibles';

-- 2. Table timeline_events — traçabilité du suivi
CREATE TABLE timeline_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dossier_ab_id UUID NOT NULL REFERENCES dossiers_ab(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('visite', 'relance', 'reponse', 'contre_visite', 'offre', 'perdu', 'clos')),
  date TIMESTAMPTZ DEFAULT NOW(),
  resultat TEXT,
  note TEXT,
  job_id UUID REFERENCES jobs(id),
  agent_id UUID REFERENCES agents(id),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_timeline_dossier ON timeline_events(dossier_ab_id);
CREATE INDEX idx_timeline_events_date ON timeline_events(date DESC);

COMMENT ON TABLE timeline_events IS 'Timeline suivi colis : visite → relance → réponse → offre/perdu';

-- 3. Fonction trigger — auto-créer dossier_ab après job DONE
CREATE OR REPLACE FUNCTION create_dossier_ab_from_job()
RETURNS TRIGGER AS $$
DECLARE
  v_intention INT;
  v_points_forts TEXT[];
  v_points_faibles TEXT[];
  v_dossier_id UUID;
  v_so JSONB;
BEGIN
  IF NEW.status = 'DONE' AND NEW.acquereur_id IS NOT NULL AND NEW.bien_id IS NOT NULL THEN
    v_so := COALESCE(NEW.structured_output, '{}'::jsonb);

    -- Intention : analyse_decision.intention_score ou defaut 5
    v_intention := LEAST(10, GREATEST(1, COALESCE(
      (v_so->'analyse_decision'->>'intention_score')::INT,
      (v_so->>'intention_score')::INT,
      5
    )));

    -- Points forts/faibles depuis structured_output
    SELECT COALESCE(
      (SELECT array_agg(x) FROM jsonb_array_elements_text(v_so->'accroches_relance'->'points_forts') x),
      (SELECT array_agg(x) FROM jsonb_array_elements_text(v_so->'points_forts') x),
      ARRAY[]::TEXT[]
    ) INTO v_points_forts;

    SELECT COALESCE(
      (SELECT array_agg(x) FROM jsonb_array_elements_text(v_so->'contraintes'->'objections_negociables') x),
      (SELECT array_agg(x) FROM jsonb_array_elements_text(v_so->'points_faibles') x),
      ARRAY[]::TEXT[]
    ) INTO v_points_faibles;

    INSERT INTO dossiers_ab (
      acquereur_id, bien_id, agent_id, dernier_job_id,
      intention_score, statut, points_forts, points_faibles
    )
    VALUES (
      NEW.acquereur_id,
      NEW.bien_id,
      NEW.agent_id,
      NEW.id,
      v_intention,
      CASE WHEN v_intention >= 8 THEN 'chaud' WHEN v_intention >= 5 THEN 'tiede' ELSE 'froid' END,
      v_points_forts,
      v_points_faibles
    )
    ON CONFLICT (acquereur_id, bien_id, agent_id) DO UPDATE SET
      dernier_job_id = NEW.id,
      intention_score = EXCLUDED.intention_score,
      statut = EXCLUDED.statut,
      points_forts = COALESCE(EXCLUDED.points_forts, dossiers_ab.points_forts),
      points_faibles = COALESCE(EXCLUDED.points_faibles, dossiers_ab.points_faibles),
      updated_at = NOW();

    -- Créer événement visite dans timeline
    SELECT id INTO v_dossier_id
    FROM dossiers_ab
    WHERE acquereur_id = NEW.acquereur_id
      AND bien_id = NEW.bien_id
      AND (agent_id IS NOT DISTINCT FROM NEW.agent_id);

    IF v_dossier_id IS NOT NULL THEN
      INSERT INTO timeline_events (dossier_ab_id, type, date, job_id, agent_id)
      VALUES (v_dossier_id, 'visite', NEW.created_at, NEW.id, NEW.agent_id);
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 4. Trigger sur jobs
CREATE TRIGGER trigger_create_dossier_ab
  AFTER UPDATE ON jobs
  FOR EACH ROW
  EXECUTE FUNCTION create_dossier_ab_from_job();

-- 5. Vue enrichie dossiers_ab_enrichis (toutes colonnes dossier + acquéreur, bien, CR)
CREATE VIEW dossiers_ab_enrichis AS
SELECT
  d.id, d.acquereur_id, d.bien_id, d.agent_id, d.dernier_job_id,
  d.intention_score, d.statut, d.points_forts, d.points_faibles, d.objections,
  d.created_at, d.updated_at,
  a.nom AS acquereur_nom,
  a.email AS acquereur_email,
  a.telephone AS acquereur_telephone,
  b.adresse AS bien_adresse,
  j.output_vendor AS cr_vendeur,
  j.output_internal AS cr_interne,
  j.created_at AS derniere_visite_at,
  (SELECT COUNT(*) FROM timeline_events te WHERE te.dossier_ab_id = d.id) AS nb_events,
  (SELECT MAX(te.date) FROM timeline_events te WHERE te.dossier_ab_id = d.id) AS derniere_activite
FROM dossiers_ab d
LEFT JOIN acquereurs a ON d.acquereur_id = a.id
LEFT JOIN biens b ON d.bien_id = b.id
LEFT JOIN jobs j ON j.id = d.dernier_job_id;

COMMENT ON VIEW dossiers_ab_enrichis IS 'Dossiers AB avec infos acquéreur, bien, CR, nb events';

-- 6. Vue v_dossiers_ab (compat API — PROMPT 2 mettra à jour les endpoints)
-- Shape : acquereur_nom, bien_adresse, dernier_job_id, cr_vendeur, cr_interne, derniere_visite_at...
CREATE VIEW v_dossiers_ab AS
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
  d.dernier_job_id,
  j.output_vendor AS cr_vendeur,
  j.output_internal AS cr_interne,
  j.created_at AS derniere_visite_at,
  d.statut
FROM dossiers_ab d
LEFT JOIN acquereurs a ON a.id = d.acquereur_id
LEFT JOIN biens b ON b.id = d.bien_id
LEFT JOIN jobs j ON j.id = d.dernier_job_id;

COMMENT ON VIEW v_dossiers_ab IS 'Compat API liste dossiers — utiliser v_dossiers_ab ou dossiers_ab_enrichis';
