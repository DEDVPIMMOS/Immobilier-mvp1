-- À exécuter manuellement dans Supabase SQL Editor

ALTER TABLE agents ADD COLUMN IF NOT EXISTS google_calendar_id text;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS whatsapp_phone text;
