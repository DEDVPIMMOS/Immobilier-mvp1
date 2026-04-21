-- Migration timeline_events v2 — Ajouter colonnes pour timeline acqId×bienId
-- À exécuter dans Supabase SQL Editor (une seule fois)
-- Les colonnes existantes (dossier_ab_id, type, date, resultat, note, job_id, action_id, agent_id) sont conservées

ALTER TABLE timeline_events ADD COLUMN IF NOT EXISTS acquereur_id UUID REFERENCES acquereurs(id);
ALTER TABLE timeline_events ADD COLUMN IF NOT EXISTS bien_id UUID REFERENCES biens(id);
ALTER TABLE timeline_events ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'agent';
ALTER TABLE timeline_events ADD COLUMN IF NOT EXISTS contenu TEXT;
ALTER TABLE timeline_events ADD COLUMN IF NOT EXISTS montant NUMERIC;
ALTER TABLE timeline_events ADD COLUMN IF NOT EXISTS ia_analyse JSONB;
ALTER TABLE timeline_events ADD COLUMN IF NOT EXISTS type_event TEXT;
ALTER TABLE timeline_events ADD COLUMN IF NOT EXISTS date_event TIMESTAMPTZ;

-- Index pour performance des requêtes acqId×bienId
CREATE INDEX IF NOT EXISTS idx_timeline_acq_bien ON timeline_events(acquereur_id, bien_id);
