# Skill — Travailler dans le module CRON

## Jobs actifs
| Job | Endpoint | Fréquence | cron-job.org |
|-----|----------|-----------|-------------|
| Briefing matin | GET /api/cron/morning-briefing | 8h30 Paris | configuré |
| Suivi proactif | GET /api/cron/suivi-proactif | 9h00 Paris | configuré |
| Calendar check | GET /api/cron/calendar-check | /15 min | configuré |
| CR vendeur hebdo | GET /api/cron/cr-vendeur-hebdo | dim 18h Paris | 0 16 * * 0 UTC |
| Notifications | GET /api/cron/notifications | /2h | 0 */2 * * * UTC |

## Ajouter un nouveau CRON
1. Créer fichier dans src/modules/cron/
2. Exporter fonction run[Nom]()
3. Ajouter endpoint GET /api/cron/[nom] dans health.js
4. Anti-doublon : Map event ID + TTL 24h (cleanExpired)
5. Max envois/jour/agent (éviter flood WhatsApp)
6. Configurer sur cron-job.org (URL Railway)
7. Retourner { success: boolean, sent: number }

## Google Calendar
Auth: GoogleAuth avec credentials (pas JWT)
privateKey: .replace(/\\n/g, '\n') obligatoire
Scope: calendar (lecture+écriture)
calendarId = process.env.GOOGLE_CALENDAR_ID

## WhatsApp
Importer depuis whatsapp/client : sendTextMessage, sendQuickReplyButtons
Agent phone : process.env.WHATSAPP_AGENT_PHONE
Max message : 4000 chars (marge sécurité sous 4096)
