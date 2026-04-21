-- À exécuter manuellement dans Supabase SQL Editor
-- Supprime les doublons (garde le plus récent) puis ajoute une contrainte UNIQUE

DELETE FROM dossiers_ab a
USING dossiers_ab b
WHERE a.acquereur_id = b.acquereur_id
AND a.bien_id = b.bien_id
AND a.created_at < b.created_at;

ALTER TABLE dossiers_ab
ADD CONSTRAINT unique_acquereur_bien
UNIQUE (acquereur_id, bien_id);
