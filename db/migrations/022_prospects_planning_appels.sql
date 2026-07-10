-- 022_prospects_planning_appels.sql
-- À exécuter manuellement dans Supabase SQL Editor (comme 018, 020, 021).
-- NE PAS exécuter depuis le code Node.
--
-- Ajoute à `prospects` les 3 colonnes de planning d'appel que le flux vocal va
-- remplir à partir de maintenant (elles n'existaient nulle part en local).
-- 100 % ADDITIF : aucune colonne existante modifiée/supprimée, aucun DEFAULT,
-- tout nullable (les leads déjà en base restent NULL tant qu'aucun appel n'a eu lieu).
--
-- NOTE : ceci N'EST PAS la migration dialer 020_dialer_calls.sql (gelée, collision
-- avec la table `calls`). Migration neuve et indépendante. `dernier_appel_at` porte
-- le même nom/type que celui prévu par 020 → `if not exists` rend les deux compatibles.

alter table prospects add column if not exists rdv_datetime     timestamptz;  -- date + heure du RDV (quand statut = RDV_PRIS), dictée par Arthur
alter table prospects add column if not exists date_relance     date;         -- jour où rappeler un lead reporté (statut APPELER avec report futur)
alter table prospects add column if not exists dernier_appel_at timestamptz;  -- horodatage du dernier appel passé (rotation / anti-rappel trop rapide)
