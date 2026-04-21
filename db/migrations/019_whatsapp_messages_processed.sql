-- 019_whatsapp_messages_processed.sql
-- À exécuter manuellement dans Supabase SQL Editor.
--
-- Dedup persistant des messages WhatsApp entrants. Avant, la déduplication
-- vivait dans une Map in-process (routes.js) — perdue à chaque restart Railway.
-- Meta peut retry un même message_id quand notre webhook n'a pas répondu 200
-- assez vite ; sans dedup persistant, on régénérait 2× le CR / l'action.
--
-- Usage : upsert(message_id) avec onConflict ignoreDuplicates côté client —
-- si la row existait déjà, data = [] → on ignore le message.
--
-- Pas de RLS : usage serveur uniquement via service-role key.

CREATE TABLE IF NOT EXISTS whatsapp_messages_processed (
  message_id text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_processed_created_at
  ON whatsapp_messages_processed(created_at);
