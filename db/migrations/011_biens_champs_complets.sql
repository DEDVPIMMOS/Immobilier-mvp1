-- Migration 011 : Ajout colonnes complètes à la table biens
ALTER TABLE biens ADD COLUMN IF NOT EXISTS nb_chambres integer;
ALTER TABLE biens ADD COLUMN IF NOT EXISTS type_bien text;
ALTER TABLE biens ADD COLUMN IF NOT EXISTS dpe text;
ALTER TABLE biens ADD COLUMN IF NOT EXISTS etage integer;
ALTER TABLE biens ADD COLUMN IF NOT EXISTS nb_etages_immeuble integer;
ALTER TABLE biens ADD COLUMN IF NOT EXISTS ascenseur boolean DEFAULT false;
ALTER TABLE biens ADD COLUMN IF NOT EXISTS parking boolean DEFAULT false;
ALTER TABLE biens ADD COLUMN IF NOT EXISTS balcon boolean DEFAULT false;
ALTER TABLE biens ADD COLUMN IF NOT EXISTS terrasse boolean DEFAULT false;
ALTER TABLE biens ADD COLUMN IF NOT EXISTS cave boolean DEFAULT false;
ALTER TABLE biens ADD COLUMN IF NOT EXISTS exposition text;
ALTER TABLE biens ADD COLUMN IF NOT EXISTS charges_copro integer;
ALTER TABLE biens ADD COLUMN IF NOT EXISTS annee_construction integer;
ALTER TABLE biens ADD COLUMN IF NOT EXISTS statut_mandat text;
ALTER TABLE biens ADD COLUMN IF NOT EXISTS photos_urls jsonb DEFAULT '[]';
-- Migration 011 OK
