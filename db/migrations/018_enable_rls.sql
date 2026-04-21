-- RLS ImmOS — À exécuter manuellement dans Supabase SQL Editor
-- NE PAS exécuter depuis le code Node
-- Note : numéro 018 au lieu de 011 demandé car 011 est déjà occupé
-- par 011_biens_champs_complets.sql et 011_upload_tokens.sql.

ALTER TABLE agencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE biens ENABLE ROW LEVEL SECURITY;
ALTER TABLE acquereurs ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE dossiers_ab ENABLE ROW LEVEL SECURITY;
ALTER TABLE dossier_ab ENABLE ROW LEVEL SECURITY;
ALTER TABLE actions_suivi ENABLE ROW LEVEL SECURITY;
ALTER TABLE timeline_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE feedbacks ENABLE ROW LEVEL SECURITY;
ALTER TABLE tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE acquereur_tags ENABLE ROW LEVEL SECURITY;

-- Bloquer accès anon direct (le backend bypasse via service_role_key — c'est normal)
CREATE POLICY "block_anon_agencies" ON agencies FOR ALL TO anon USING (false);
CREATE POLICY "block_anon_agents" ON agents FOR ALL TO anon USING (false);
CREATE POLICY "block_anon_users" ON users FOR ALL TO anon USING (false);
CREATE POLICY "block_anon_agent_profiles" ON agent_profiles FOR ALL TO anon USING (false);
CREATE POLICY "block_anon_biens" ON biens FOR ALL TO anon USING (false);
CREATE POLICY "block_anon_acquereurs" ON acquereurs FOR ALL TO anon USING (false);
CREATE POLICY "block_anon_jobs" ON jobs FOR ALL TO anon USING (false);
CREATE POLICY "block_anon_dossiers_ab" ON dossiers_ab FOR ALL TO anon USING (false);
CREATE POLICY "block_anon_dossier_ab" ON dossier_ab FOR ALL TO anon USING (false);
CREATE POLICY "block_anon_actions_suivi" ON actions_suivi FOR ALL TO anon USING (false);
CREATE POLICY "block_anon_timeline_events" ON timeline_events FOR ALL TO anon USING (false);
CREATE POLICY "block_anon_feedbacks" ON feedbacks FOR ALL TO anon USING (false);
CREATE POLICY "block_anon_tags" ON tags FOR ALL TO anon USING (false);
CREATE POLICY "block_anon_acquereur_tags" ON acquereur_tags FOR ALL TO anon USING (false);
