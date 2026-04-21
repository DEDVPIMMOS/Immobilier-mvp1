-- À exécuter manuellement dans Supabase SQL Editor

CREATE TABLE agent_memory (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agent_phone TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('perso', 'pro', 'preferences', 'style')),
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  source TEXT DEFAULT 'observation' CHECK (source IN ('conversation', 'observation', 'explicite')),
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(agent_phone, key)
);

CREATE INDEX idx_agent_memory_phone ON agent_memory(agent_phone);
