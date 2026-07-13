-- 025_prospects_suivi_gagne.sql
-- À exécuter manuellement dans Supabase SQL Editor (comme 018, 020, 021, 022).
-- NE PAS exécuter depuis le code Node.
--
-- F2a — Rotation de suivi des clients GAGNE dans le sprint (tous les 3 jours).
-- Ajoute la date du dernier suivi effectué : le trieur ré-injecte un client GAGNE dans la file
-- quand (aujourd'hui - date_dernier_suivi_gagne) >= 3 jours (ou si la date est nulle = jamais suivi).
-- Le bouton « Suivi fait » du tunnel remet cette date à aujourd'hui (rotation relancée).
--
-- 100 % ADDITIF : aucune colonne existante modifiée/supprimée, pas de DEFAULT, nullable
-- (les clients GAGNE déjà en base restent NULL → dûs au prochain sprint, ce qui est le comportement voulu).
-- Colonne LOCALE (jamais poussée à l'API Snapss ; sync.mapLead ne l'écrit pas → jamais écrasée).

alter table prospects add column if not exists date_dernier_suivi_gagne date;  -- F2a : jour du dernier suivi d'un client GAGNE (rotation 3 j)
