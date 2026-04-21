-- 009-fix-timeline-fk.sql
-- À exécuter manuellement dans Supabase SQL Editor
--
-- Problème : timeline_events.dossier_ab_id pointe vers la table "dossier_ab" (sans s)
-- mais le code utilise "dossiers_ab" (avec s). Les timeline events ne sont jamais liés.
--
-- Cette migration :
-- 1. Copie les données de dossier_ab → dossiers_ab (sans doublons)
-- 2. Met à jour les dossier_ab_id dans timeline_events pour pointer vers dossiers_ab
-- 3. Recrée la FK vers dossiers_ab
--
-- BACKUP RECOMMANDÉ avant exécution.

BEGIN;

-- Étape 1 : Copier les dossiers de "dossier_ab" vers "dossiers_ab" (sans doublons)
-- On matche par le couple (acquereur_id, bien_id) qui est unique dans dossiers_ab
INSERT INTO dossiers_ab (id, acquereur_id, bien_id, agent_id, dernier_job_id, intention_score, statut)
SELECT d.id, d.acquereur_id, d.bien_id, d.agent_id, d.dernier_job_id, d.intention_score, d.statut
FROM dossier_ab d
WHERE NOT EXISTS (
  SELECT 1 FROM dossiers_ab ds
  WHERE ds.acquereur_id = d.acquereur_id AND ds.bien_id = d.bien_id
)
ON CONFLICT (acquereur_id, bien_id) DO NOTHING;

-- Étape 2 : Pour les timeline_events dont le dossier_ab_id pointe vers "dossier_ab",
-- remapper vers l'ID correspondant dans "dossiers_ab" (par acquereur_id + bien_id)
UPDATE timeline_events te
SET dossier_ab_id = ds.id
FROM dossier_ab d
JOIN dossiers_ab ds ON ds.acquereur_id = d.acquereur_id AND ds.bien_id = d.bien_id
WHERE te.dossier_ab_id = d.id
  AND te.dossier_ab_id != ds.id;

-- Étape 3 : Supprimer l'ancienne FK vers dossier_ab (sans s)
-- Le nom de la contrainte peut varier — on cherche le bon nom
DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  SELECT tc.constraint_name INTO constraint_name
  FROM information_schema.table_constraints tc
  JOIN information_schema.constraint_column_usage ccu ON tc.constraint_name = ccu.constraint_name
  WHERE tc.table_name = 'timeline_events'
    AND tc.constraint_type = 'FOREIGN KEY'
    AND ccu.column_name = 'dossier_ab_id'
    AND ccu.table_name = 'dossier_ab'
  LIMIT 1;

  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE timeline_events DROP CONSTRAINT %I', constraint_name);
    RAISE NOTICE 'FK supprimée : %', constraint_name;
  ELSE
    RAISE NOTICE 'Aucune FK vers dossier_ab trouvée (peut-être déjà supprimée)';
  END IF;
END $$;

-- Étape 4 : Créer la nouvelle FK vers dossiers_ab (avec s)
ALTER TABLE timeline_events
  ADD CONSTRAINT timeline_events_dossier_ab_id_fkey
  FOREIGN KEY (dossier_ab_id) REFERENCES dossiers_ab(id)
  ON DELETE SET NULL;

-- Vérification
DO $$
DECLARE
  orphan_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO orphan_count
  FROM timeline_events te
  WHERE te.dossier_ab_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM dossiers_ab ds WHERE ds.id = te.dossier_ab_id);

  IF orphan_count > 0 THEN
    RAISE WARNING '% timeline_events avec dossier_ab_id orphelin', orphan_count;
  ELSE
    RAISE NOTICE 'OK — tous les dossier_ab_id pointent vers dossiers_ab';
  END IF;
END $$;

COMMIT;
