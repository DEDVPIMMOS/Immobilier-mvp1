-- ============================================================
-- MVP1 - Schema Supabase (dump reel)
-- Tables utilisees : jobs, acquereurs
-- agencies, users definis mais non utilises dans le flux actuel
-- ============================================================

-- Table des agences (pour plus tard : multi-tenant)
CREATE TABLE IF NOT EXISTS agencies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  settings_json JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Table des utilisateurs (pour plus tard : auth)
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  agency_id UUID REFERENCES agencies(id),
  role TEXT NOT NULL DEFAULT 'agent' CHECK (role IN ('admin', 'agent')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Table des jobs : tout ce qui est extrait de l'enregistrement
CREATE TABLE IF NOT EXISTS jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID REFERENCES agencies(id),
  user_id UUID REFERENCES users(id),

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status TEXT NOT NULL DEFAULT 'UPLOADED' CHECK (status IN (
    'UPLOADED', 'QUEUED', 'TRANSCRIBING', 'CLEANING', 'DIARIZING', 'WRITING', 'DONE', 'FAILED'
  )),

  -- Fichier audio (URL Supabase Storage ou /files/audio/)
  audio_url TEXT,
  audio_duration_sec REAL,

  -- Meta saisies a l'upload (adresse, type, nom proprio, acquereur, etc.)
  input_meta_json JSONB DEFAULT '{}',

  -- Transcription
  transcript_raw TEXT,
  transcript_clean TEXT,

  -- Diarisation (optionnel)
  diarization_json JSONB,

  -- Comptes-rendus generes
  output_vendor TEXT,
  output_internal TEXT,

  -- Validation & envoi controles (MVP1)
  agent_status TEXT DEFAULT 'GENERATED' CHECK (agent_status IN ('GENERATED', 'VALIDATED', 'MODIFIED', 'SENT')),
  output_vendor_edited TEXT,
  output_internal_edited TEXT,
  version_history JSONB DEFAULT '[]',
  send_log JSONB DEFAULT '{}',

  -- Donnees structurees pour suivi / MVP2
  structured_output JSONB DEFAULT '{}',

  -- Profil social denormalise
  profil_social JSONB,

  -- Erreur
  error_step TEXT,
  error_message TEXT,

  -- Performance
  timings_json JSONB DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_jobs_created_at ON jobs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_jobs_agency ON jobs(agency_id);

COMMENT ON TABLE jobs IS 'Un job = une visite uploadee + transcription + CR vendeur + CR interne';
COMMENT ON COLUMN jobs.input_meta_json IS 'adresse, nom_proprietaire, nom_acquereur, acquereur_email (acquereur_contact), type, agent_signature, etc.';
COMMENT ON COLUMN jobs.structured_output IS 'profil_acheteur, analyse_decision, contraintes, accroches_relance, action_immediate, bien_adresse, acquereur_email';

-- ============================================================
-- Table acquereurs (creee/mise a jour a chaque job DONE)
-- Cle de regroupement : email OU telephone
-- ============================================================
CREATE TABLE IF NOT EXISTS acquereurs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID REFERENCES agencies(id),

  email TEXT,
  telephone TEXT,
  nom TEXT,

  type_acheteur TEXT CHECK (type_acheteur IN ('premier_achat', 'investisseur', 'rapprochement', 'agrandissement', 'divorce', 'retraite')),
  situation_logement TEXT CHECK (situation_logement IN ('locataire', 'proprietaire_vendeur', 'proprietaire_sans_vente', 'heberge')),
  verbatim_prix TEXT,
  prix_ideal INTEGER,
  prix_max INTEGER,

  intention_score INTEGER DEFAULT 5 CHECK (intention_score >= 0 AND intention_score <= 10),
  confidence_level TEXT DEFAULT 'fragile' CHECK (confidence_level IN ('solide', 'fragile', 'hesitant', 'passif')),
  statut_suivi TEXT DEFAULT 'nouveau',

  dealbreakers JSONB DEFAULT '[]',
  objections JSONB DEFAULT '[]',
  points_forts JSONB DEFAULT '[]',
  priorites JSONB DEFAULT '[]',

  derniere_visite_id UUID REFERENCES jobs(id),
  nombre_visites INTEGER DEFAULT 1,

  date_prochaine_relance TIMESTAMPTZ,
  action_suggeree TEXT,

  profil_social JSONB DEFAULT '{}',

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_acquereurs_agency ON acquereurs(agency_id);
CREATE INDEX IF NOT EXISTS idx_acquereurs_date_relance ON acquereurs(date_prochaine_relance) WHERE date_prochaine_relance IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_acquereurs_score ON acquereurs(intention_score);
CREATE INDEX IF NOT EXISTS idx_acquereurs_email ON acquereurs(email);
CREATE INDEX IF NOT EXISTS idx_acquereurs_telephone ON acquereurs(telephone);
CREATE INDEX IF NOT EXISTS idx_acquereurs_updated ON acquereurs(updated_at DESC);

COMMENT ON TABLE acquereurs IS 'Acquereur = client suivi ; upsert a chaque job DONE si acquereur_contact rempli';
