-- Migration 008: Ajout colonnes signaux enrichis
-- Contexte: Le LLM extrait maintenant 4 catégories de signaux (points_forts_bien,
-- points_vigilance, signaux_achat, questions_a_creuser). Ces colonnes stockent
-- les données extraites pour affichage dans le dashboard et dossier-ab.

ALTER TABLE acquereurs
  ADD COLUMN IF NOT EXISTS points_vigilance JSONB DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS signaux_achat JSONB DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS questions_a_creuser JSONB DEFAULT '[]';

ALTER TABLE dossiers_ab
  ADD COLUMN IF NOT EXISTS signaux_achat TEXT[] DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS questions_a_creuser TEXT[] DEFAULT '{}';
