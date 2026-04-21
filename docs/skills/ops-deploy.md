---
name: ops-deploy
description: Déploiement et configuration. Utilise ce skill quand on parle de Railway, variables d'environnement, déploiement, cron-job.org, ou mise en production.
---

# Déploiement ImmOS

## Railway
- Auto-deploy depuis GitHub branche mvp2
- Redéployer : Deployments → 3 points → Redeploy
- Variables : onglet Variables (attention guillemets parasites copiés depuis JSON)
- Logs : Deployments → dernier déploiement → Deploy Logs

## Variables d'env requises
SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY
GROQ_API_KEY, DEEPGRAM_API_KEY, ASSEMBLYAI_API_KEY
WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_WEBHOOK_VERIFY_TOKEN
WHATSAPP_AGENT_PHONE, WHATSAPP_AGENT_PRENOM
GOOGLE_CALENDAR_ID, GOOGLE_CLIENT_EMAIL, GOOGLE_PRIVATE_KEY
AUTH_DISABLED=true (dev), JWT_SECRET (prod)

## CRON jobs (cron-job.org)
| Job | URL | Fréquence |
|-----|-----|-----------|
| Briefing matin | .../api/cron/morning-briefing | 8h30 Paris |
| Suivi proactif | .../api/cron/suivi-proactif | 9h00 Paris |
| Calendar check | .../api/cron/calendar-check | /15 min |

## Piège connu
GOOGLE_PRIVATE_KEY copiée depuis JSON avec guillemets → Railway stocke les " → auth échoue
