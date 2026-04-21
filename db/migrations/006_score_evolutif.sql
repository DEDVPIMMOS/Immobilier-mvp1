-- ============================================================
-- SCORE ÉVOLUTIF — Recalcul automatique intention_score
-- Exécuter dans Supabase SQL Editor
-- ============================================================
-- Logique :
--   - Score de base : dernière valeur structured_output (analyse_decision.intention_score)
--   - +1 si 2+ visites dans les 7 derniers jours
--   - +1 si dernière visite < 3 jours
--   - -1 si dernière visite > 14 jours
--   - -2 si dernière visite > 30 jours
--   - Score final : clamp entre 1 et 10
-- ============================================================

-- 1. Table historisation des recalculs (pour évolution dans le temps)
CREATE TABLE IF NOT EXISTS acquereur_score_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  acquereur_id UUID NOT NULL REFERENCES acquereurs(id) ON DELETE CASCADE,
  score INTEGER NOT NULL CHECK (score >= 1 AND score <= 10),
  raison_changement TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_score_history_acquereur ON acquereur_score_history(acquereur_id);
CREATE INDEX IF NOT EXISTS idx_score_history_created ON acquereur_score_history(created_at DESC);
COMMENT ON TABLE acquereur_score_history IS 'Historique des recalculs de score évolutif pour affichage courbe';

-- 2. Fonction recalculate_intention_score(acquereur_id UUID)
CREATE OR REPLACE FUNCTION recalculate_intention_score(p_acquereur_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_base_score INTEGER := 5;
  v_score INTEGER;
  v_modifier INTEGER := 0;
  v_reasons TEXT[] := '{}';
  v_last_visit_at TIMESTAMPTZ;
  v_jours_depuis_visite NUMERIC;
  v_nb_visites_7j INTEGER;
  v_dernier_job_id UUID;
  v_structured_output JSONB;
BEGIN
  -- Récupérer le dernier job DONE pour cet acquéreur
  SELECT j.id, j.created_at, j.structured_output
  INTO v_dernier_job_id, v_last_visit_at, v_structured_output
  FROM jobs j
  WHERE j.acquereur_id = p_acquereur_id
    AND j.status = 'DONE'
    AND j.structured_output IS NOT NULL
  ORDER BY j.created_at DESC
  LIMIT 1;

  -- Score de base : extraction depuis structured_output
  IF v_structured_output IS NOT NULL THEN
    v_base_score := COALESCE(
      (v_structured_output->'analyse_decision'->>'intention_score')::INTEGER,
      v_base_score
    );
    v_base_score := GREATEST(1, LEAST(10, v_base_score));
  END IF;

  -- Si pas de visite, score par défaut
  IF v_last_visit_at IS NULL THEN
    v_score := v_base_score;
    v_reasons := array_append(v_reasons, 'Aucune visite DONE');
  ELSE
    v_jours_depuis_visite := EXTRACT(EPOCH FROM (now() - v_last_visit_at)) / 86400;
    v_score := v_base_score;

    -- Nombre de visites DONE dans les 7 derniers jours
    SELECT COUNT(*)::INTEGER
    INTO v_nb_visites_7j
    FROM jobs
    WHERE acquereur_id = p_acquereur_id
      AND status = 'DONE'
      AND created_at >= now() - INTERVAL '7 days';

    -- +1 si 2+ visites dans les 7 derniers jours
    IF v_nb_visites_7j >= 2 THEN
      v_modifier := v_modifier + 1;
      v_reasons := array_append(v_reasons, '+1: 2+ visites en 7j');
    END IF;

    -- +1 si dernière visite < 3 jours
    IF v_jours_depuis_visite < 3 THEN
      v_modifier := v_modifier + 1;
      v_reasons := array_append(v_reasons, '+1: visite < 3j');
    END IF;

    -- -1 si dernière visite > 14 jours, -2 si > 30 jours (remplace -1)
    IF v_jours_depuis_visite > 30 THEN
      v_modifier := v_modifier - 2;
      v_reasons := array_append(v_reasons, '-2: visite > 30j');
    ELSIF v_jours_depuis_visite > 14 THEN
      v_modifier := v_modifier - 1;
      v_reasons := array_append(v_reasons, '-1: visite > 14j');
    END IF;

    v_score := v_base_score + v_modifier;
    v_score := GREATEST(1, LEAST(10, v_score));

    IF array_length(v_reasons, 1) IS NULL THEN
      v_reasons := array_append(v_reasons, 'Base LLM');
    END IF;
  END IF;

  -- Mise à jour acquereurs.intention_score
  UPDATE acquereurs
  SET intention_score = v_score,
      updated_at = now()
  WHERE id = p_acquereur_id;

  -- Historisation
  INSERT INTO acquereur_score_history (acquereur_id, score, raison_changement)
  VALUES (p_acquereur_id, v_score, array_to_string(v_reasons, ' ; '));

  RETURN v_score;
END;
$$;
COMMENT ON FUNCTION recalculate_intention_score IS 'Recalcule intention_score selon visites récentes et base LLM';

-- 3. Trigger : recalculer après UPDATE job vers DONE
CREATE OR REPLACE FUNCTION trg_recalc_score_after_job_done()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  -- Ne déclencher que si statut devient DONE et acquereur_id renseigné
  IF NEW.status = 'DONE' AND NEW.acquereur_id IS NOT NULL
     AND (OLD.status IS DISTINCT FROM 'DONE' OR OLD.acquereur_id IS DISTINCT FROM NEW.acquereur_id) THEN
    PERFORM recalculate_intention_score(NEW.acquereur_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_job_done_recalc_score ON jobs;
CREATE TRIGGER trg_job_done_recalc_score
  AFTER UPDATE ON jobs
  FOR EACH ROW
  EXECUTE PROCEDURE trg_recalc_score_after_job_done();

COMMENT ON TRIGGER trg_job_done_recalc_score ON jobs IS 'Recalcule intention_score acquéreur quand job passe à DONE';

-- 4. Vue évolution score dans le temps
DROP VIEW IF EXISTS score_evolution CASCADE;
CREATE VIEW score_evolution AS
SELECT
  h.acquereur_id,
  a.nom AS acquereur_nom,
  a.email AS acquereur_email,
  h.score,
  h.raison_changement,
  h.created_at AS date_recalcul
FROM acquereur_score_history h
JOIN acquereurs a ON a.id = h.acquereur_id
ORDER BY h.acquereur_id, h.created_at DESC;

COMMENT ON VIEW score_evolution IS 'Historique des recalculs de score pour tous les acquéreurs';
