# CONTEXT.md — ImmOS Calls — Etat juin 2026

## Projet
ImmOS est un outil IA personnel d'analyse d'appels commerciaux B2B.

Arthur fait du cold call pour Design-Me (agence web Rennes — packages site + SEO + maintenance en leasing LOCAM pour PME).
Apres chaque appel, il envoie l'audio sur WhatsApp.
ImmOS transcrit, analyse, et renvoie un feedback factuel en moins de 60 secondes.

Objectif immediat : etre utile des le premier appel.
Objectif long terme : detecter les patterns comportementaux correles aux closes apres 150+ appels.

- **Repo** : `github.com/DEDVPIMMOS/Immobilier-mvp1`
- **Branche** : `mvp2`
- **URL prod** : `https://immobilier-mvp2-production.up.railway.app`
- **Supabase ref** : `fiideudnmdeuwlmyhiut`

## Stack

| Composant      | Technologie                              |
|----------------|------------------------------------------|
| Backend        | Node.js / Express                        |
| Base donnees   | Supabase (PostgreSQL)                    |
| Transcription  | Deepgram Nova-2 FR (diarize + utterances)|
| LLM analyse    | Groq llama-3.3-70b-versatile             |
| LLM fallback   | Groq llama-3.1-8b-instant                |
| WhatsApp       | Meta Business API v21.0                  |
| Deploiement    | Railway — auto-deploy sur push mvp2      |
| Frontend       | Vanilla HTML/JS                          |
| Auth           | JWT (AUTH_DISABLED=true en local)         |
| Monitoring     | Sentry + Better Stack                    |

## Architecture fichiers

```
server.js                     # Entry point Express
src/
  routes/                     # Routes Express modulaires
  modules/
    calls/                    # Pipeline analyse appels <- COEUR
    whatsapp/                 # Reception audio WhatsApp
    pipeline/                 # Transcription Deepgram
    crm/                      # Prospects + scoring LOCAM
    cron/                     # Briefing matin
    auth/                     # JWT
    analytics/                # KPIs appels
  shared/                     # supabase.js, helpers.js
public/                       # Frontend vanilla HTML
db/migrations/                # SQL 001->011
```

## Module calls/ — pipeline principal

Flow : audio WhatsApp -> Deepgram (diarize) -> metriques deterministes (Node.js) -> Groq analyse JSON strict -> feedback WhatsApp -> stockage Supabase

### Fichiers

| Fichier        | Role                                        |
|----------------|---------------------------------------------|
| pipeline.js    | Orchestrateur principal                     |
| transcribe.js  | Appel Deepgram Nova-2 FR                    |
| analyze.js     | Prompt Groq — JSON strict, 0 hallucination  |
| metrics.js     | Metriques deterministes depuis timestamps   |
| feedback.js    | Formatte message WhatsApp final             |

### Tables Supabase

- calls — appel enregistre, transcript, metriques, analyse, feedback
- prospects — societe, SIRET, CA estime, locam_eligible

## Ce qui est live

- Webhook WhatsApp securise HMAC + dedup message_id
- Reception audio -> Deepgram -> Groq -> reponse WA
- Error logger : /api/health/errors
- API cost tracker : /api/health/costs

## Ce qui est en cours (v1)

Etape 1 : pipeline contenu bout-en-bout
-> transcript + analyse structure/objections/signaux/LOCAM + feedback WhatsApp
-> Stockage table calls

Etape 2 : metriques deterministes
-> debit, ratio parole/ecoute, silences, interruptions calcules depuis timestamps Deepgram (jamais par le LLM)

Etape 3 : table prospects + association
-> prospect_id sur chaque call
-> enrichissement progressif locam_eligible

## Ce qui vient apres (ne pas builder maintenant)

- Briefing matin : 8 prospects a appeler aujourd'hui
- Patterns comportementaux : apres 150+ appels
- Dashboard coaching : courbes de progression
- Consentement enregistrement : phrase orale obligatoire en debut d'appel (RGPD)

## Contexte Design-Me (client pour les calls)

- Cible : PME solvables, CA > 500k, SIRET actif +2 ans, pas de micro-entrepreneurs
- Offre : site web + SEO + maintenance, 200-400/mois x 24-48 mois via LOCAM
- LOCAM : partenaire leasing B2B — paie Design-Me upfront, client mensualise
- Commission Arthur : 25% du contrat total
- Methode : cold call exclusivement

## Regles critiques Supabase

- Jamais .single() -> toujours .maybeSingle() ou .limit(1) avec check manuel
- UUID toujours complet — jamais .like() sur UUID
- Pas de classes JS -> module.exports functions
- require('dotenv').config() dans tous les scripts
- MAX_TOKENS Groq >= 8000
- sanitizeForPrompt() avant tout appel Groq

## Variables d'environnement

SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY
GROQ_API_KEY, DEEPGRAM_API_KEY
WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID
WHATSAPP_WEBHOOK_VERIFY_TOKEN, WHATSAPP_APP_SECRET
JWT_SECRET (ou AUTH_DISABLED=true)
ADMIN_SECRET, APP_URL
