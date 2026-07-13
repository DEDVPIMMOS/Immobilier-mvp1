-- 024_closers.sql
-- Table de mapping : numéro WhatsApp d'un closer → SA clé API partenaire Snapss + son nom.
-- Multi-tenant : chaque closer a SA clé, donc son propre périmètre de leads côté API Snapss.
-- À exécuter MANUELLEMENT dans Supabase SQL Editor (comme 018, 020, 021, 022).
-- NE PAS exécuter depuis le code Node.
--
-- ⚠️ SÉCURITÉ — les clés API sont SENSIBLES :
--   • Ce fichier ne contient AUCUNE clé (schéma seulement). Les clés réelles sont insérées
--     à la main dans Supabase (bloc INSERT fourni séparément, JAMAIS commité dans git).
--   • RLS activé sans policy → seule la service-role key (backend ImmOS) lit la table.
--     L'anon key ne peut rien lire : les clés ne fuient jamais côté client.

create table if not exists closers (
  numero_whatsapp text primary key,               -- format Meta : chiffres sans « + » (ex. 33612345678)
  snapss_api_key  text not null,                  -- clé API partenaire Snapss du closer (SENSIBLE)
  nom             text not null,                  -- nom affiché / signature de repli
  actif           boolean not null default true,  -- désactiver un closer sans supprimer sa ligne
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- RLS : deny-all par défaut. Le backend lit via la service-role key (qui bypass RLS).
-- Aucune policy définie → aucun accès anon/authenticated → clés confinées au backend.
alter table closers enable row level security;

comment on table closers is
  'Mapping numéro WhatsApp -> clé API Snapss + nom, pour l''isolation multi-closer (ImmOS). Clés sensibles : lues uniquement par le backend via service-role.';
