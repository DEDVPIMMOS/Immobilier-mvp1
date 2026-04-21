-- Migration : refonte agent_memory → schéma v2 (categorie/contenu/importance)
-- À exécuter manuellement dans Supabase SQL Editor

DROP INDEX IF EXISTS idx_agent_memory_phone;
DROP TABLE IF EXISTS agent_memory;

CREATE TABLE agent_memory (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agent_phone TEXT NOT NULL,
  categorie TEXT NOT NULL CHECK (categorie IN ('client','preference','tache','contexte','perso')),
  contenu TEXT NOT NULL,
  importance INTEGER DEFAULT 3 CHECK (importance BETWEEN 1 AND 5),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX ON agent_memory(agent_phone, importance DESC, updated_at DESC);
