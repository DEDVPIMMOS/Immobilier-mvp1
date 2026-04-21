-- ============================================================
-- Schéma Supabase — MVP Compte-rendu de visite
-- À exécuter dans Supabase : SQL Editor → New query → Coller → Run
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

  -- Fichier audio (URL dans Supabase Storage)
  audio_url TEXT,
  audio_duration_sec REAL,

  -- Meta saisies à l'upload (adresse, type de visite)
  input_meta_json JSONB DEFAULT '{}',

  -- Transcription (données extraites brutes)
  transcript_raw TEXT,
  transcript_clean TEXT,

  -- Diarisation (optionnel) : qui parle quand
  diarization_json JSONB,

  -- Comptes-rendus générés (outputs principaux)
  output_vendor TEXT,
  output_internal TEXT,

  -- Validation & envoi contrôlé (MVP1)
  agent_status TEXT DEFAULT 'GENERATED' CHECK (agent_status IN ('GENERATED', 'VALIDATED', 'MODIFIED', 'SENT')),
  output_vendor_edited TEXT,
  output_internal_edited TEXT,
  version_history JSONB DEFAULT '[]',
  send_log JSONB DEFAULT '{}',

  -- Données structurées pour suivi / Logiciel 2 (tags, statut, actions…)
  structured_output JSONB DEFAULT '{}',

  -- Profil social extrait (composition, métiers, famille) — dénormalisé pour accès rapide
  profil_social JSONB,

  -- En cas d'erreur
  error_step TEXT,
  error_message TEXT,

  -- Performance : durée par étape
  timings_json JSONB DEFAULT '{}'
);

-- Index pour lister les jobs récents et par statut
CREATE INDEX IF NOT EXISTS idx_jobs_created_at ON jobs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_jobs_agency ON jobs(agency_id);

-- Commentaires (optionnel, pour se repérer dans Supabase)
COMMENT ON TABLE jobs IS 'Un job = un enregistrement uploadé + toutes les données extraites (transcription, CR vendeur, CR interne)';
COMMENT ON COLUMN jobs.transcript_raw IS 'Transcription brute Whisper (avec timecodes si besoin)';
COMMENT ON COLUMN jobs.transcript_clean IS 'Transcription nettoyée (ponctuation, répétitions enlevées)';
COMMENT ON COLUMN jobs.output_vendor IS 'Compte-rendu vendeur (texte prêt à envoyer)';
COMMENT ON COLUMN jobs.output_internal IS 'Compte-rendu interne agence (suivi, actions, tags)';
-- structured_output : schéma complet MVP1→L2/L3 (voir docs/STRUCTURED-OUTPUT-SCHEMA.md)
-- Contient : visite_id, audio_quality, profil_acheteur, analyse_decision, contraintes, accroches_relance, action_immediate.
COMMENT ON COLUMN jobs.structured_output IS 'JSON : profil_acheteur, analyse_decision, contraintes, accroches_relance, action_immediate (voir docs/STRUCTURED-OUTPUT-SCHEMA.md)';

-- ============================================================
-- Table acquereurs (pont L1 → L2, préparation L3)
-- Une ligne par acquéreur (email ou téléphone), mise à jour à chaque job DONE.
-- Règles : champs obligatoires toujours renseignés, optionnels peuvent être NULL, listes fusionnées.
-- ============================================================
CREATE TABLE IF NOT EXISTS acquereurs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID REFERENCES agencies(id),

  -- Identifiants (regroupement des visites d'un même client)
  email TEXT,
  telephone TEXT,
  nom TEXT,

  -- Optionnels (peuvent être NULL au début)
  type_acheteur TEXT CHECK (type_acheteur IN ('premier_achat', 'investisseur', 'rapprochement', 'agrandissement', 'divorce', 'retraite')),
  situation_logement TEXT CHECK (situation_logement IN ('locataire', 'proprietaire_vendeur', 'proprietaire_sans_vente', 'heberge')),
  verbatim_prix TEXT,
  prix_ideal INTEGER,
  prix_max INTEGER,

  -- Obligatoires (valeurs par défaut)
  intention_score INTEGER DEFAULT 5 CHECK (intention_score >= 0 AND intention_score <= 10),
  confidence_level TEXT DEFAULT 'fragile' CHECK (confidence_level IN ('solide', 'fragile', 'hesitant', 'passif')),
  statut_suivi TEXT DEFAULT 'nouveau',

  -- Listes JSONB (jamais null, [] par défaut)
  dealbreakers JSONB DEFAULT '[]',
  objections JSONB DEFAULT '[]',
  points_forts JSONB DEFAULT '[]',
  priorites JSONB DEFAULT '[]',

  -- Liens
  derniere_visite_id UUID REFERENCES jobs(id),
  nombre_visites INTEGER DEFAULT 1,

  -- MVP2 (relances)
  date_prochaine_relance TIMESTAMPTZ,
  action_suggeree TEXT,

  -- Profil social (fusionné à chaque visite)
  profil_social JSONB DEFAULT '{}',

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_acquereurs_agency ON acquereurs(agency_id);
CREATE INDEX IF NOT EXISTS idx_acquereurs_date_relance ON acquereurs(date_prochaine_relance) WHERE date_prochaine_relance IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_acquereurs_score ON acquereurs(intention_score);
CREATE INDEX IF NOT EXISTS idx_acquereurs_email ON acquereurs(email);
CREATE INDEX IF NOT EXISTS idx_acquereurs_telephone ON acquereurs(telephone);

COMMENT ON TABLE acquereurs IS 'Acquéreur = client suivi ; upsert à chaque job DONE (structured_output). L2 suivi, L3 prospection.';

-- ============================================================
-- Migration : si les tables existent déjà, exécuter uniquement :
-- ALTER TABLE jobs ADD COLUMN IF NOT EXISTS profil_social JSONB;
-- ALTER TABLE acquereurs ADD COLUMN IF NOT EXISTS profil_social JSONB DEFAULT '{}';
-- Validation & envoi contrôlé :
-- ALTER TABLE jobs ADD COLUMN IF NOT EXISTS agent_status TEXT DEFAULT 'GENERATED';
-- ALTER TABLE jobs ADD COLUMN IF NOT EXISTS output_vendor_edited TEXT;
-- ALTER TABLE jobs ADD COLUMN IF NOT EXISTS output_internal_edited TEXT;
-- ALTER TABLE jobs ADD COLUMN IF NOT EXISTS version_history JSONB DEFAULT '[]';
-- ALTER TABLE jobs ADD COLUMN IF NOT EXISTS send_log JSONB DEFAULT '{}';
-- (Si agent_status existe déjà sans CHECK, pas de souci ; Supabase accepte les valeurs.)
-- ============================================================
