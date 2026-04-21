-- Remplir les valeurs avant exécution
INSERT INTO agents (email, password_hash, nom, whatsapp_phone, google_calendar_id)
VALUES
  ('arthur@immos.tech', 'PLACEHOLDER', 'Arthur', '+33XXXXXXXXX', 'CALENDAR_ID_ARTHUR'),
  ('joachim@immos.tech', 'PLACEHOLDER', 'Joachim', '+33XXXXXXXXX', 'CALENDAR_ID_JOACHIM')
ON CONFLICT (email) DO UPDATE SET
  whatsapp_phone = EXCLUDED.whatsapp_phone,
  google_calendar_id = EXCLUDED.google_calendar_id;
