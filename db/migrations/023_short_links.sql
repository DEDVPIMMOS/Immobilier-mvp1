-- 023_short_links.sql
-- À exécuter manuellement dans Supabase SQL Editor (comme 018, 020, 021, 022).
-- NE PAS exécuter depuis le code Node.
--
-- Table du shortener maison pour les liens wa.me du recap (trop longs pour WhatsApp).
-- La route GET /w/<code> résout `code` → 302 vers `target_url` (le wa.me pré-rempli).
-- TTL applicatif : 7 jours (filtré à la LECTURE ; un lien plus vieux n'est plus résolu).
-- 100 % ADDITIF : nouvelle table isolée, ne touche à rien d'existant. Tant qu'elle n'existe
-- pas, le shortener dégrade proprement (le recap affiche le lien wa.me complet).

create table if not exists short_links (
  code       text primary key,                          -- 6-7 caractères alphanumériques, aléatoire
  target_url text not null,                              -- URL wa.me complète pré-remplie (aucune autre cible)
  created_at timestamptz not null default now()
);

-- Purge/expiration : le TTL est appliqué à la lecture (created_at > now() - 7 jours).
-- Cet index accélère une purge périodique optionnelle (delete … where created_at < now() - interval '7 days').
create index if not exists idx_short_links_created_at on short_links (created_at);
