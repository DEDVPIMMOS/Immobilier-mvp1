-- 026_prospects_registre.sql
-- À exécuter manuellement dans Supabase SQL Editor (comme 018, 020, 021, 022, 025).
-- NE PAS exécuter depuis le code Node. Validé par Arthur le 2026-07-16 (Q4a) : le registre
-- de politesse est une propriété de la RELATION avec le prospect, pas d'une session.
--
-- prospects.registre : 'tu' | 'vous'. NULL = défaut produit (tutoiement, commerces de proximité).
-- Posé quand le closer donne une retouche de registre ("vouvoie" / "tutoie") sur un lead ;
-- lu par la génération ET la passe de réécriture pour TOUS les futurs messages de ce prospect.
--
-- 100 % ADDITIF : aucune colonne existante modifiée/supprimée, pas de DEFAULT, nullable
-- (tous les prospects existants restent NULL → tutoiement par défaut, comportement inchangé).
-- Colonne LOCALE (jamais poussée à l'API Snapss ; sync.mapLead ne l'écrit pas → jamais écrasée).

ALTER TABLE prospects
  ADD COLUMN IF NOT EXISTS registre text
  CHECK (registre IS NULL OR registre IN ('tu', 'vous'));

COMMENT ON COLUMN prospects.registre IS
  'Registre de politesse mémorisé par lead (tu/vous), posé par une retouche du closer. NULL = tutoiement par défaut.';
