-- Migration timeline_events v3 — Rendre dossier_ab_id nullable
-- À exécuter dans Supabase SQL Editor (une seule fois)
-- Raison : les nouveaux events utilisent acquereur_id+bien_id directement,
-- sans passer par la table dossiers_ab. dossier_ab_id reste rempli quand disponible.

ALTER TABLE timeline_events ALTER COLUMN dossier_ab_id DROP NOT NULL;
