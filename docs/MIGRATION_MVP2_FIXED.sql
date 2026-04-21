-- ============================================================
-- MIGRATION MVP2 - CORRECTION COMPLÈTE (SANS temperature)
-- ============================================================

-- 1. Supprimer les vues si elles existent
DROP VIEW IF EXISTS v_dossiers_ab CASCADE;
DROP VIEW IF EXISTS dossiers_ab CASCADE;

-- 2. Table biens (si manquante)
CREATE TABLE IF NOT EXISTS biens (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    adresse TEXT UNIQUE NOT NULL,
    nom_vendeur TEXT,
    email_vendeur TEXT,
    prix INTEGER,
    agent_id UUID REFERENCES agents(id),
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

-- 3. Ajouter colonnes dans jobs (si manquantes)
ALTER TABLE jobs 
    ADD COLUMN IF NOT EXISTS acquereur_id UUID REFERENCES acquereurs(id),
    ADD COLUMN IF NOT EXISTS bien_id UUID REFERENCES biens(id),
    ADD COLUMN IF NOT EXISTS agent_id UUID REFERENCES agents(id);

-- 4. Table dossiers_ab (création propre)
CREATE TABLE IF NOT EXISTS dossiers_ab (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    acquereur_id UUID REFERENCES acquereurs(id) ON DELETE CASCADE,
    bien_id UUID REFERENCES biens(id) ON DELETE CASCADE,
    dernier_job_id UUID REFERENCES jobs(id),
    date_derniere_visite TIMESTAMP,
    nb_visites INTEGER DEFAULT 0,
    statut TEXT DEFAULT 'actif',
    agent_id UUID REFERENCES agents(id),
    UNIQUE(acquereur_id, bien_id)
);

-- 5. Vue v_dossiers_ab (SANS temperature — calculée depuis intention_score)
CREATE VIEW v_dossiers_ab AS
SELECT 
    da.id,
    da.acquereur_id,
    da.bien_id,
    da.dernier_job_id,
    da.date_derniere_visite,
    da.nb_visites,
    da.statut,
    a.nom as acquereur_nom,
    a.email as acquereur_email,
    a.telephone as acquereur_tel,
    a.intention_score,
    CASE 
        WHEN a.intention_score >= 8 THEN 'chaud'
        WHEN a.intention_score >= 5 THEN 'tiede'
        ELSE 'froid'
    END as temperature,
    b.adresse as bien_adresse,
    b.prix as bien_prix,
    b.nom_vendeur,
    j.output_vendor as cr_vendeur,
    j.output_internal as cr_interne,
    j.created_at as date_dernier_job,
    da.agent_id
FROM dossiers_ab da
LEFT JOIN acquereurs a ON da.acquereur_id = a.id
LEFT JOIN biens b ON da.bien_id = b.id
LEFT JOIN jobs j ON da.dernier_job_id = j.id
ORDER BY da.date_derniere_visite DESC NULLS LAST;

-- 6. Vue dossiers_ab (alias pour compat)
CREATE VIEW dossiers_ab AS
SELECT * FROM v_dossiers_ab;

-- 7. Index
CREATE INDEX IF NOT EXISTS idx_jobs_acquereur_id ON jobs(acquereur_id);
CREATE INDEX IF NOT EXISTS idx_jobs_bien_id ON jobs(bien_id);
CREATE INDEX IF NOT EXISTS idx_jobs_agent_id ON jobs(agent_id);
CREATE INDEX IF NOT EXISTS idx_dossiers_ab_acquereur ON dossiers_ab(acquereur_id);
CREATE INDEX IF NOT EXISTS idx_dossiers_ab_bien ON dossiers_ab(bien_id);
CREATE INDEX IF NOT EXISTS idx_dossiers_ab_agent ON dossiers_ab(agent_id);
