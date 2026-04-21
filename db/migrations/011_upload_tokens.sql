-- Migration 011 : table upload_tokens pour liens photos sécurisés
-- Usage : generateUploadLink(bienId) insère un token valable 24h

CREATE TABLE IF NOT EXISTS upload_tokens (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  bien_id    UUID        REFERENCES biens(id) ON DELETE CASCADE,
  token      VARCHAR(64) UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '24 hours'),
  used       BOOLEAN     NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Index pour les lookups par token (endpoint upload)
CREATE INDEX IF NOT EXISTS idx_upload_tokens_token ON upload_tokens(token);

-- Index pour retrouver les tokens d'un bien
CREATE INDEX IF NOT EXISTS idx_upload_tokens_bien_id ON upload_tokens(bien_id);
