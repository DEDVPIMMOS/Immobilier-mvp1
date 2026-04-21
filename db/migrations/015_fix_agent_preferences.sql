-- À exécuter manuellement dans Supabase SQL Editor
-- Nettoie les doublons de préférences sans agent_id (bug NULL upsert)

-- Supprimer les rows orphelines sauf la plus récente pour agent_id IS NULL
DELETE FROM agent_preferences a
USING agent_preferences b
WHERE a.agent_id IS NULL AND b.agent_id IS NULL
AND a.updated_at < b.updated_at;

-- Supprimer les doublons par agent_id (garder le plus récent)
DELETE FROM agent_preferences a
USING agent_preferences b
WHERE a.agent_id IS NOT NULL
AND a.agent_id = b.agent_id
AND a.updated_at < b.updated_at;

-- Créer un index unique partiel pour agent_id NULL (Postgres permet un seul NULL)
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_preferences_null
ON agent_preferences ((agent_id IS NULL)) WHERE agent_id IS NULL;
