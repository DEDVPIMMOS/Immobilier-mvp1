# WhatsApp — Agent conversationnel IA sur WhatsApp Business API
L'agent immo interagit par vocaux et messages. ImmOS transcrit, génère les CRs, score, relance, commandes vocales.

## Fichiers
| Fichier | Rôle | Lignes |
|---------|------|--------|
| flows.js | Machine à états : sessions, boutons, dispatch | 423 |
| routes.js | Webhook GET/POST, dedup, transcription Deepgram | 251 |
| query.js | Interrogation dossier "Où en est X ?" | 259 |
| persist.js | Persistance Supabase post-CR | 233 |
| commands.js | Commandes avancées : visite, offre, perdu, relance, CR | 230 |
| scheduler.js | Relances auto planifiées | 228 |
| agent.js | Assistant conversationnel free-form Groq | 205 |
| cr-vendeur-handlers.js | Boutons CR vendeur hebdo | 115 |
| client.js | Envoi messages Meta Graph API v21.0 | 120 |
| index.js | Barrel export | 6 |

## Endpoints
| Méthode | Route | Description |
|---------|-------|-------------|
| GET | /webhook/whatsapp | Vérification webhook Meta (challenge) |
| POST | /webhook/whatsapp | Réception messages WhatsApp (dedup + signature) |

## Commandes textuelles (commands.js)
schedule_visit, send_cr, register_offer, mark_lost, schedule_followup
Extraction params : regex + Groq 8b fallback. Création Calendar si configuré.

## Tables : jobs, acquereurs, biens, dossiers_ab, actions_suivi, timeline_events
## Env vars : WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_WEBHOOK_VERIFY_TOKEN, WHATSAPP_AGENT_PHONE, GROQ_API_KEY, DEEPGRAM_API_KEY

## Bugs résolus (ne pas réintroduire)
- UUID tronqué dans boutons → TOUJOURS UUID complet + .eq() jamais .like()
- hasContext=false → extraction identifiants_visite depuis structured_output

## Changelog
- Commandes vocales avancées (commands.js) : 5 types de commandes
- Calendar scope → lecture+écriture (création événements)
- Idempotence webhook : dedup message_id (Map TTL 1h)
