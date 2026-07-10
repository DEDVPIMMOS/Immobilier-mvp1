# Module dialer — Twilio Voice + Call Intelligence (snapss)

Remplace Orum/Nooks (dialer) + Gong (call intelligence) pour le closing SNAPSS,
en réutilisant le pipeline Deepgram/LLM du projet. V1 mono-ligne (pas de
parallèle — valider le flux sur ~50 appels avant, cf. brain/decisions).

## Flux
`POST /api/calls/initiate {leadId}` → Twilio appelle le lead (numéro FR ou UK
selon l'indicatif — présence locale) → TwiML `<Dial>` bridge le closer
(`TWILIO_CLOSER_NUMBER`) → enregistrement + AMD async → webhook
`/webhooks/twilio/call-status` (200 immédiat, traitement async) → download mp3
→ Deepgram nova-2 fr diarize → LLM (Groq 70b par défaut ; `DIALER_LLM=claude`
en opt-in) → ligne `calls` + update `prospects`.

## Fichiers
| Fichier | Rôle |
|---|---|
| twilio.js | client Twilio, normalisation E.164, pickCallerId FR/UK, initiateCall, AMD, signature webhook |
| routes.js | webhooks Twilio (signés) + POST /api/calls/initiate + GET /api/health/dialer (X-Admin-Secret) |
| call-intelligence.js | download → transcription diarisée → analyse LLM → calls + prospects |
| prompts.js | buildCallSummaryPrompt + mapping statut appel → statut pipeline SNAPSS |

## Base
- Table `calls` + colonnes `prospects.dernier_appel_at/dernier_appel_statut/date_rappel` : migration `db/migrations/020_dialer_calls.sql` (à exécuter dans Supabase SQL Editor).
- ⚠️ `prospects.statut` est réécrasé à chaque syncLeads (SNAPSS → local). Les colonnes `dernier_appel_*` survivent. L'écriture vers le CRM SNAPSS = partie d'Arthur (sync.js reste lecture seule).

## Env
`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_NUMBER_FR`, `TWILIO_NUMBER_UK`
(les 4 ou aucune — partiel = fail fast au boot), `TWILIO_CLOSER_NUMBER`,
`TWILIO_WEBHOOK_BASE_URL` (défaut `APP_URL` ; ngrok en local), `DIALER_LLM`.

## Test manuel
```bash
curl -X POST $APP_URL/api/calls/initiate \
  -H "X-Admin-Secret: $ADMIN_SECRET" -H "Content-Type: application/json" \
  -d '{"leadId": "<uuid prospects>"}'
# puis vérifier la ligne calls : transcript + statut + prochaine_action remplis
curl -H "X-Admin-Secret: $ADMIN_SECRET" $APP_URL/api/health/dialer
```
Tests unitaires : `npx vitest run tests/dialer-phone.test.js`
