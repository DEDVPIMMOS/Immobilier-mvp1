-- Contrainte UNIQUE sur acquereurs.email (évite doublons)
-- Exécuter dans Supabase SQL Editor si pas déjà fait

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'unique_acquereurs_email'
    ) THEN
        ALTER TABLE acquereurs
        ADD CONSTRAINT unique_acquereurs_email
        UNIQUE (email);
    END IF;
END $$;
