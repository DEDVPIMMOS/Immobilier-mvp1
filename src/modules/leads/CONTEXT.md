# CONTEXT — Leads Intake (ImmOS Radar)

## Ce qui est implémenté

Pipeline complet email → CRM :
1. Postmark Inbound envoie un POST webhook quand un email de prospect arrive
2. Vérification HMAC-SHA256 (signature Postmark)
3. Extraction Groq 70b : sujet + corps → fiche JSON structurée (nom, email, tel, bien, budget, portail)
4. Déduplication : check timeline_events sur email + bien_reference (fallback email + subject)
5. Persistance : INSERT acquereurs (statut=nouveau, agent_id=null) + timeline_events (type=lead_intake)
6. Reply Resend : email au prospect avec bouton WhatsApp (lien wa.me pré-rempli)

Réponse 200 immédiate à Postmark, traitement async. Cible < 30s total.

## Routes

| Route | Méthode | Description |
|-------|---------|-------------|
| /leads/intake | POST | Webhook Postmark (production) |
| /leads/intake/health | GET | Health check (vérifie env vars) |
| /leads/intake/test | GET | Simulateur dev-only (404 en prod) |

## Variables d'environnement

| Variable | Rôle |
|----------|------|
| POSTMARK_INBOUND_SECRET | HMAC signature verification (skip si absent = dev) |
| RESEND_API_KEY | Envoi reply email (skip si absent) |
| LEADS_EMAIL_DOMAIN | Domaine expéditeur reply (fallback: immos.tech) |
| AGENT_PHONE | Numéro wa.me dans le bouton reply |
| GROQ_API_KEY | Extraction lead (via groq-client partagé) |

## Portails supportés

SeLoger, LeBonCoin, Bienici, autre (détection via domaine expéditeur).

## Ce qui manque

- Notification WhatsApp à l'agent quand un lead arrive (actuellement seul le reply email est envoyé)
- Assignment auto agent_id (actuellement null → pas visible dans le CRM filtré par agent)
- Rate limit côté app (implémenté mais req.app.locals.rateLimit n'est pas branché dans server.js)
- Tests automatisés
