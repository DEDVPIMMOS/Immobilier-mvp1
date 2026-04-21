-- ============================================================
-- ADD FEEDBACKS TABLE FOR HALLUCINATION & ERROR TRACKING
-- ============================================================

-- Créer table feedbacks pour tracker hallucinations, erreurs etc
CREATE TABLE IF NOT EXISTS feedbacks (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    job_id UUID REFERENCES jobs(id) ON DELETE CASCADE,
    agent_id UUID REFERENCES agents(id) ON DELETE SET NULL,
    type TEXT NOT NULL, -- 'hallucination', 'erreur_cr', 'bug', 'quality_issue'
    severity TEXT DEFAULT 'medium', -- 'low', 'medium', 'high', 'critical'
    message TEXT,
    details JSONB,
    resolved BOOLEAN DEFAULT FALSE,
    resolution_notes TEXT,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

-- Index pour recherche rapide par job et agent
CREATE INDEX IF NOT EXISTS idx_feedbacks_job ON feedbacks(job_id);
CREATE INDEX IF NOT EXISTS idx_feedbacks_agent ON feedbacks(agent_id);
CREATE INDEX IF NOT EXISTS idx_feedbacks_type ON feedbacks(type);
CREATE INDEX IF NOT EXISTS idx_feedbacks_created ON feedbacks(created_at DESC);
