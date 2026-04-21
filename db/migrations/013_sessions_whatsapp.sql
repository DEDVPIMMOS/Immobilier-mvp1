-- À exécuter manuellement dans Supabase SQL Editor

CREATE TABLE IF NOT EXISTS sessions_whatsapp (
  phone text PRIMARY KEY,
  state jsonb NOT NULL,
  updated_at timestamptz DEFAULT now()
);
