-- 020_dialer_calls.sql — Dialer Twilio + call intelligence (module snapss)
-- À exécuter manuellement dans Supabase SQL Editor (comme 018_enable_rls.sql)
-- NE PAS exécuter depuis le code Node

-- Table calls : un enregistrement par appel sortant Twilio
CREATE TABLE IF NOT EXISTS calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id uuid REFERENCES prospects(id) ON DELETE SET NULL,
  call_sid text UNIQUE NOT NULL,            -- ID Twilio (CAxxxx)
  phone_number text,                        -- numéro appelé (E.164)
  from_number text,                         -- numéro Twilio utilisé (présence locale FR/UK)
  answered_by text,                         -- résultat AMD Twilio : human, machine_start, machine_end_beep, fax, unknown
  duration_seconds int,
  recording_url text,
  transcript text,
  statut text,                              -- vente_conclue | interesse_a_relancer | pas_interesse | rappel_demande | injoignable
  objections jsonb DEFAULT '[]'::jsonb,
  resume text,
  prochaine_action text,
  date_rappel_suggeree date,
  processing_status text DEFAULT 'initie',  -- initie | complete | traite | erreur
  error text,                               -- message d'erreur pipeline (transcription/LLM), pour debug
  llm_provider text,                        -- groq | anthropic (audit coûts)
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS calls_lead_id_idx ON calls(lead_id);
CREATE INDEX IF NOT EXISTS calls_statut_idx ON calls(statut);

-- RLS : accès backend uniquement via service_role (pattern 018 — anon bloqué)
ALTER TABLE calls ENABLE ROW LEVEL SECURITY;
CREATE POLICY "block_anon_calls" ON calls FOR ALL TO anon USING (false);

-- Colonnes d'appel sur prospects : survivent à la synchro SNAPSS (sync.js ne les
-- écrit jamais dans son upsert, contrairement à statut qui est écrasé à chaque sync)
ALTER TABLE prospects ADD COLUMN IF NOT EXISTS dernier_appel_at timestamptz;
ALTER TABLE prospects ADD COLUMN IF NOT EXISTS dernier_appel_statut text;
ALTER TABLE prospects ADD COLUMN IF NOT EXISTS date_rappel date;
