# SKILL — Leads Intake (ImmOS Radar)

Pipeline automatisé qui transforme un email de prospect portail en fiche acquéreur CRM et envoie un reply avec bouton WhatsApp.

## Fichiers

| Fichier | Rôle | Lignes |
|---------|------|--------|
| intake.js | Router Express : webhook POST, HMAC verify, dedup, persist, orchestration async | 290 |
| parser.js | Extraction Groq 70b : email brut → fiche JSON stricte (null-first, jamais inventer) | 106 |
| reply.js | Envoi reply email Resend : bouton wa.me pré-rempli, HTML + texte plain | 118 |

## Routes

| Route | Méthode | Auth | Description |
|-------|---------|------|-------------|
| /leads/intake | POST | HMAC Postmark | Webhook production |
| /leads/intake/health | GET | Public | Health check env vars |
| /leads/intake/test | GET | Dev only | Simulateur (404 en prod). ?dry=1 parse only, ?reply=1 envoie |

## Tables Supabase

| Table | Accès | Usage |
|-------|-------|-------|
| acquereurs | INSERT | Fiche acquéreur (nom, email, tel, prix_max, statut=nouveau, agent_id=null) |
| timeline_events | SELECT + INSERT | Dedup (type=lead_intake, email+bien_ref) + event log |

## Pipeline

```
Postmark POST → HMAC verify → extractLead(Groq 70b JSON) → findDuplicate
  → persistLead (INSERT acquereurs + timeline_events) → sendReplyEmail (Resend)
```

Réponse 200 immédiate. Tout le traitement est async (fire-and-forget avec error-logger).

## Dépendances inter-modules

- **shared/groq-client.js** : callGroq pour extraction (model 70b, temperature 0, json mode)
- **shared/error-logger.js** : log erreurs async
- **routes/index.js** : `router.use(require('../modules/leads/intake'))` — enregistrement

## Variables d'environnement

- `POSTMARK_INBOUND_SECRET` — HMAC (skip verify si absent)
- `RESEND_API_KEY` — reply email (skip si absent)
- `LEADS_EMAIL_DOMAIN` — domaine from (fallback `immos.tech`)
- `AGENT_PHONE` — numéro dans le lien wa.me

## Edge cases

- Email portail noreply (seloger, leboncoin) : détecté → null, fallback sur FromFull.Email
- Doublon email + même bien_reference : ignoré silencieusement (idempotent)
- Doublon email + même subject (si pas de bien_reference) : ignoré aussi
- Groq extraction vide : throw → error-logger, pas de persist ni reply
- RESEND_API_KEY absent : reply skip silencieux, persist effectué quand même
- POSTMARK_INBOUND_SECRET absent : HMAC skip (mode dev permissif)
- Rate limit 30 req/min/IP : implémenté mais dépend de req.app.locals.rateLimit
- Payload vide (ni subject, ni body) : 400 rejeté immédiatement
- agent_id toujours null : le lead n'est pas assigné automatiquement
