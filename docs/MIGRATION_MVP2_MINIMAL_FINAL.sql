-- ============================================================
-- MIGRATION MVP2 - MINIMAL ET VÉRIFIÉ
-- ============================================================

-- 1. Supprimer avec ordre correct: vues puis table
DROP VIEW IF EXISTS dossiers_ab CASCADE;
DROP VIEW IF EXISTS v_dossiers_ab CASCADE;
DROP TABLE IF EXISTS dossiers_ab CASCADE;

-- 2. Créer la table dossiers_ab
CREATE TABLE dossiers_ab (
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

-- 3. Vue v_dossiers_ab (COLONNES VÉRIFIÉES UNIQUEMENT)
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
    a.intention_score,
    CASE 
        WHEN a.intention_score >= 8 THEN 'chaud'
        WHEN a.intention_score >= 5 THEN 'tiede'
        ELSE 'froid'
    END as temperature,
    b.adresse as bien_adresse,
    j.output_vendor as cr_vendeur,
    j.output_internal as cr_interne,
    j.created_at as date_dernier_job,
    da.agent_id
FROM dossiers_ab da
LEFT JOIN acquereurs a ON da.acquereur_id = a.id
LEFT JOIN biens b ON da.bien_id = b.id
LEFT JOIN jobs j ON da.dernier_job_id = j.id;

-- 4. Index
CREATE INDEX IF NOT EXISTS idx_dossiers_ab_acquereur ON dossiers_ab(acquereur_id);
CREATE INDEX IF NOT EXISTS idx_dossiers_ab_bien ON dossiers_ab(bien_id);
CREATE INDEX IF NOT EXISTS idx_dossiers_ab_agent ON dossiers_ab(agent_id);
