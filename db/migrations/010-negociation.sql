-- À exécuter dans Supabase SQL Editor
-- Ajoute les colonnes de suivi de négociation aux dossiers_ab

ALTER TABLE dossiers_ab ADD COLUMN IF NOT EXISTS nego_prix_initial integer;
ALTER TABLE dossiers_ab ADD COLUMN IF NOT EXISTS nego_offres jsonb DEFAULT '[]';
ALTER TABLE dossiers_ab ADD COLUMN IF NOT EXISTS nego_statut text; -- 'offre' | 'contre_offre_vendeur' | 'contre_offre_acquereur' | 'accord' | 'refus'
ALTER TABLE dossiers_ab ADD COLUMN IF NOT EXISTS nego_ecart integer; -- différence restante entre dernière offre acq et vendeur
ALTER TABLE dossiers_ab ADD COLUMN IF NOT EXISTS nego_deadline timestamptz;
