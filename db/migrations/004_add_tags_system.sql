-- ============================================================
-- SYSTÈME DE TAGS — Acquéreurs
-- Exécuter dans Supabase SQL Editor
-- ============================================================

-- 1. Table tags
CREATE TABLE IF NOT EXISTS tags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  label TEXT NOT NULL UNIQUE,
  couleur TEXT DEFAULT '#888888'
);
CREATE INDEX IF NOT EXISTS idx_tags_label ON tags(label);

-- 2. Table liaison acquereur_tags
CREATE TABLE IF NOT EXISTS acquereur_tags (
  acquereur_id UUID NOT NULL REFERENCES acquereurs(id) ON DELETE CASCADE,
  tag_id UUID NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (acquereur_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_acquereur_tags_acquereur ON acquereur_tags(acquereur_id);
CREATE INDEX IF NOT EXISTS idx_acquereur_tags_tag ON acquereur_tags(tag_id);

-- 3. Tags par défaut (insert si absents)
INSERT INTO tags (label, couleur) VALUES
  ('Budget élevé', '#22c55e'),
  ('Pressé', '#ef4444'),
  ('Indécis', '#f97316'),
  ('Primo-accédant', '#3b82f6'),
  ('Investisseur', '#8b5cf6')
ON CONFLICT (label) DO NOTHING;

-- 4. Fonction auto_tag_acquereur — applique tags selon structured_output du dernier job
CREATE OR REPLACE FUNCTION auto_tag_acquereur(p_acquereur_id UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_so JSONB;
  v_budget INTEGER;
  v_score INTEGER;
  v_text TEXT;
  v_tag_id UUID;
BEGIN
  SELECT structured_output INTO v_so
  FROM jobs
  WHERE acquereur_id = p_acquereur_id AND status = 'DONE'
  ORDER BY created_at DESC
  LIMIT 1;

  IF v_so IS NULL THEN
    RETURN;
  END IF;

  v_text := COALESCE(v_so::TEXT, '') || COALESCE((v_so->'compte_rendu_vendeur')::TEXT, '') || COALESCE((v_so->'compte_rendu_interne')::TEXT, '');

  -- Budget > 500k
  v_budget := (v_so->'contraintes'->'tolerances'->>'prix_max_acceptable')::INTEGER;
  IF v_budget IS NULL THEN
    v_budget := (v_so->'contraintes'->'tolerances'->>'prix_ideal')::INTEGER;
  END IF;
  IF v_budget >= 500000 THEN
    SELECT id INTO v_tag_id FROM tags WHERE label = 'Budget élevé' LIMIT 1;
    IF v_tag_id IS NOT NULL THEN
      INSERT INTO acquereur_tags (acquereur_id, tag_id) VALUES (p_acquereur_id, v_tag_id)
      ON CONFLICT (acquereur_id, tag_id) DO NOTHING;
    END IF;
  END IF;

  -- Délai < 3 mois
  IF v_text ~* '(3\s*mois|trois\s*mois|dans\s*moins|avant\s*[0-3]\s*mois|urgent)' THEN
    SELECT id INTO v_tag_id FROM tags WHERE label = 'Pressé' LIMIT 1;
    IF v_tag_id IS NOT NULL THEN
      INSERT INTO acquereur_tags (acquereur_id, tag_id) VALUES (p_acquereur_id, v_tag_id)
      ON CONFLICT (acquereur_id, tag_id) DO NOTHING;
    END IF;
  END IF;

  -- Score < 5
  v_score := (v_so->'analyse_decision'->>'intention_score')::INTEGER;
  IF v_score IS NOT NULL AND v_score < 5 THEN
    SELECT id INTO v_tag_id FROM tags WHERE label = 'Indécis' LIMIT 1;
    IF v_tag_id IS NOT NULL THEN
      INSERT INTO acquereur_tags (acquereur_id, tag_id) VALUES (p_acquereur_id, v_tag_id)
      ON CONFLICT (acquereur_id, tag_id) DO NOTHING;
    END IF;
  END IF;

  -- Premier achat
  IF v_text ~* '(premier\s*achat|primo|première\s*acquisition)' THEN
    SELECT id INTO v_tag_id FROM tags WHERE label = 'Primo-accédant' LIMIT 1;
    IF v_tag_id IS NOT NULL THEN
      INSERT INTO acquereur_tags (acquereur_id, tag_id) VALUES (p_acquereur_id, v_tag_id)
      ON CONFLICT (acquereur_id, tag_id) DO NOTHING;
    END IF;
  END IF;

  -- Investisseur
  IF v_text ~* '(investissement|investisseur|louer|location|rentabilité)' THEN
    SELECT id INTO v_tag_id FROM tags WHERE label = 'Investisseur' LIMIT 1;
    IF v_tag_id IS NOT NULL THEN
      INSERT INTO acquereur_tags (acquereur_id, tag_id) VALUES (p_acquereur_id, v_tag_id)
      ON CONFLICT (acquereur_id, tag_id) DO NOTHING;
    END IF;
  END IF;
END;
$$;

COMMENT ON FUNCTION auto_tag_acquereur IS 'Applique tags automatiques selon structured_output du dernier job';

-- 5. Trigger : après UPDATE job vers DONE
CREATE OR REPLACE FUNCTION trg_auto_tag_after_job_done()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'DONE' AND NEW.acquereur_id IS NOT NULL THEN
    PERFORM auto_tag_acquereur(NEW.acquereur_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_job_done_auto_tag ON jobs;
CREATE TRIGGER trg_job_done_auto_tag
  AFTER UPDATE ON jobs
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'DONE')
  EXECUTE PROCEDURE trg_auto_tag_after_job_done();
