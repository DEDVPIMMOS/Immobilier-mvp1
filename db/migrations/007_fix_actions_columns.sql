-- Si insert actions_suivi échoue (colonnes manquantes)
-- Exécuter dans Supabase SQL Editor

ALTER TABLE actions_suivi ADD COLUMN IF NOT EXISTS type_action TEXT;
ALTER TABLE actions_suivi ADD COLUMN IF NOT EXISTS delai TEXT;
ALTER TABLE actions_suivi ADD COLUMN IF NOT EXISTS date_prevue TIMESTAMPTZ;
ALTER TABLE actions_suivi ADD COLUMN IF NOT EXISTS statut TEXT DEFAULT 'a_faire';
ALTER TABLE actions_suivi ADD COLUMN IF NOT EXISTS priorite TEXT DEFAULT 'normale';
ALTER TABLE actions_suivi ADD COLUMN IF NOT EXISTS argumentaire TEXT;
ALTER TABLE actions_suivi ADD COLUMN IF NOT EXISTS objet_email_suggere TEXT DEFAULT '';
ALTER TABLE actions_suivi ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT now();
ALTER TABLE actions_suivi ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT now();
