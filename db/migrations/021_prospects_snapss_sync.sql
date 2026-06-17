-- 021_prospects_snapss_sync.sql
-- Aligne la table prospects sur les champs des leads de l'API Snapss (GET /leads).
-- Additif uniquement : on NE touche PAS aux colonnes legacy (siret, ca_estime,
-- anciennete_ans, locam_eligible) — elles restent NULL.
-- Mapping : entreprise -> nom_entreprise (existante), telephone/secteur réutilisées.

alter table prospects add column if not exists snapss_id   text;      -- id du lead Snapss (clé de sync)
alter table prospects add column if not exists nom_contact text;      -- lead.nom (personne)
alter table prospects add column if not exists email       text;      -- lead.email
alter table prospects add column if not exists statut      text;      -- enum statuts §3 (valeur machine)
alter table prospects add column if not exists metier      text;      -- enum metier §3
alter table prospects add column if not exists segment     text;      -- lead.segment
alter table prospects add column if not exists frustrations jsonb;     -- codes §3 (vient de GET /leads/:id, NULL au sync liste)
alter table prospects add column if not exists updated_at  timestamptz default now();

-- snapss_id = clé de rattachement (UNIQUE) pour l'upsert idempotent + futur calls.prospect_id.
-- Index unique : autorise plusieurs NULL (lignes non synchronisées), interdit les doublons d'id Snapss.
create unique index if not exists prospects_snapss_id_key on prospects(snapss_id);
create index if not exists idx_prospects_statut on prospects(statut);
