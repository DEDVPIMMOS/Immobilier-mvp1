# CONTEXT.md — ImmOS MVP2 — État avril 2026

## Projet
ImmOS est une suite IA pour agences immobilières haut de gamme françaises.
3 modules en circuit fermé : CR vocal → CRM intelligent → Matchmaker inter-agences.
Interface principale : WhatsApp Business API (live).
Dashboard web = interface secondaire de suivi.

- **Repo** : `github.com/Awtznator/Immobilier-mvp1`, branche `mvp2`
- **URL prod** : `https://immobilier-mvp1-production.up.railway.app`
- **Supabase ref** : `fiideudnmdeuwlmyhiut`
- **WhatsApp Phone ID** : `996058263598598`

## Stack

| Composant | Technologie |
|-----------|-------------|
| Backend | Node.js / Express — server.js ~203 lignes, modules dans src/ |
| Base de données | Supabase (PostgreSQL) |
| LLM principal | Groq llama-3.3-70b-versatile |
| LLM rapide | Groq llama-3.1-8b-instant (intent classifier + tâches légères) |
| Transcription | Deepgram Nova-2 FR |
| Enrichissement | Tavily (relances IA + questions générales) |
| WhatsApp | Meta Business API v21.0 — vérifié, token permanent |
| Calendar | Google Calendar API |
| Monitoring | Sentry (instrument.js) |
| Déploiement | Railway — auto-deploy sur push mvp2 |
| Frontend | Vanilla HTML/JS, pas de framework |
| Auth | JWT (AUTH_DISABLED=true en local) |

## Architecture fichiers
```
server.js                          # Entry point Express (~203 lignes)
src/
  routes/                          # Routes Express modulaires
    index.js                       # Agrège tous les modules
    pages.js                       # Pages HTML statiques
    mvp2.js                        # Routes legacy/stubs
  modules/
    whatsapp/                      # Interface principale agent
      agent.js                     # Catch-all conversationnel — Groq 70b + Tavily
      assistant.js                 # Questions générales immo — Groq 70b + Tavily
      intent-classifier.js         # Routage intent — 7 catégories, Groq 8b
      intent-router.js             # Dispatch par intent classifié
      state-handler.js             # Gestion états session (attente score, etc.)
      flows.js                     # Orchestrateur (34 lignes, importe sous-modules)
      cr-flow.js                   # Flow CR post-visite
      cr-modification.js           # Modification post-CR, boucle correction
      cr-vendeur-handlers.js       # Handlers CR vendeur hebdo
      correction-handlers.js       # Corrections CR, sélection bien, score
      button-handlers.js           # Handlers boutons WhatsApp
      score-handlers.js            # Scoring 9/6/3
      notif-handlers.js            # Notifications contextuelles
      commands.js                  # 5+ commandes texte/vocal
      query.js                     # Recherche CRM fuzzy multi-mots
      context.js                   # Contexte agence/agent depuis DB
      memory.js                    # Mémoire persistante agent — Supabase agent_memory, Groq 8b
      persist.js                   # Persistance bien/acquéreur/dossier/actions
      client.js                    # Client WhatsApp API (envoi messages/boutons)
      routes.js                    # Webhook WhatsApp
      scheduler.js                 # Scheduler relances polling 5min
      session-store.js             # Sessions persistées Supabase (TTL 2h)
    crm/                           # Acquéreurs, biens, dossiers, matchmaker, négociation
    pipeline/                      # Transcription audio, job pipeline, upload
    cron/                          # Briefing matin, CR vendeur hebdo, notifications, suivi proactif
    scoring/                       # Score intention, dégradation temporelle
    relance/                       # Relances frein-first Tavily + embeddings
    import/                        # Import CSV CRM
    auth/                          # JWT agents + admin
    analytics/                     # Stats KPIs
    upload/                        # Upload photos via lien WhatsApp sécurisé (token 24h)
    snapss/                        # Assistant closing SNAPSS : plan de journée, stats, fiches, sync leads
    dialer/                        # Dialer Twilio snapss : appel sortant FR/UK, enregistrement, Deepgram diarisé, analyse LLM
  shared/                          # supabase.js, groq-client.js, helpers.js, error-logger.js, api-tracker.js, transcription.js, llm.js
public/                            # Frontend vanilla HTML (landing, CRM, dashboard, upload, etc.)
db/migrations/                     # SQL 001→018 (collision : deux fichiers 011)
docs/skills/ops-*.md               # 15 skills opérationnels
```

## Ce qui est live et fonctionnel

### WhatsApp
- Webhook sécurisé HMAC + dedup message_id
- Intent classifier : 7 catégories (cr_visite, question_dossier, commande, correction, correction_cr, modification_cr, question_generale, conversation)
- Intent router : dispatch vers handler spécialisé par intent
- Flow guidé post-visite : vocal → Deepgram → Groq 70b → CR vendeur + CR manager
- Persistance auto : bien + acquéreur + job + dossierAB + actions J+2/J+7
- Scoring agent : boutons 9/6/3 → update DB
- Recherche CRM fuzzy : "où en est X ?" → résumé dossier complet
- Catch-all conversationnel Groq 70b (agent.js) avec injection heure Paris + Tavily
- Assistant questions générales : Groq 70b + Tavily enrichie (météo, immo, loi, marché)
- Scheduler relances : polling 5min, envoi WhatsApp avec boutons
- 5+ commandes texte/vocal : visite, CR, offre, perdu, relance dans X jours
- Google Calendar : création événement sur commande visite
- Briefing matin, CR vendeur hebdo, notifications contextuelles (crons)
- Modification post-CR : régénération CR vendeur sur instruction agent
- Handlers correction : correction info CR, sélection bien, correction score
- Sessions persistées Supabase : sessions_whatsapp, TTL 2h
- Mémoire persistante : extraction Groq 8b → table agent_memory
- Contexte agent : chargé depuis DB, injecté dans prompts

### CRM
- Matchmaker interne v2 : module src/modules/matchmaker/ (scorer/matcher/notifier). Algo déterministe 0-100 (budget 40+10 · pièces 25-15-5 · intention 20-12-5 · dealbreakers éliminatoire · bonus CHAUD+relance 15). Alerte WhatsApp ≥70 sur POST /bien, briefing matin 50-69. Commandes /match [adresse] et /notifier [nom].
- Suivi négociation : offres, contre-offres, deadline, barre progression
- Upload photos via lien WhatsApp sécurisé (token 24h → Supabase Storage)

### Infrastructure
- Error logger : /api/health/errors
- Cron health : /api/health/crons
- API cost tracker : /api/health/costs
- Agent metrics : /api/mvp2/track + /api/mvp2/metrics
- Import CSV : /import
- Sentry error monitoring
- Landing page v3 sur /

### Dialer snapss (backend prêt — pas encore live)
- POST /api/calls/initiate (X-Admin-Secret) → Twilio appelle le lead (numéro FR/UK selon indicatif), bridge closer, enregistre, AMD async
- Webhook /webhooks/twilio/call-status (signé) → mp3 → Deepgram nova-2 diarize → Groq 70b (ou DIALER_LLM=claude opt-in) → table `calls` + prospects.dernier_appel_*
- Bloquants avant premier appel : compte Twilio + 5 vars TWILIO_*, migration 020 dans Supabase
- V1 mono-ligne volontaire — mesurer ~50 appels avant tout dialer parallèle

## Ce qui manque (prochaines tâches)

1. Commandes 6/7/8 — liste actions, génère relance, contre-visite
2. Matchmaker inter-agences (réseau externe, commission partagée)
3. Multi-tenancy activé (agent_id nullable en prod, prévu pas activé)

## Migrations

18 fichiers SQL (001→018). Collision : deux fichiers numérotés 011.

### Exécutées en prod (confirmé) :
- 009_dossiers_ab_points_forts_faibles
- 010_fix_timeline_fk_dossiers_ab + 010_negociation
- 011_agent_preferences + 011_upload_tokens
- 012→015 (biens enrichis, pgvector, match RPC, biens champs complets)

## Bugs actifs

- AGENT_PHONE hardcodé scheduler.js:11 — OK mono-agent pilote
- Cache _rapports cr-vendeur-hebdo — boutons morts si cron pas tourné

## Variables d'environnement (22)
SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY
GROQ_API_KEY, DEEPGRAM_API_KEY, TAVILY_API_KEY
WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID
WHATSAPP_WEBHOOK_VERIFY_TOKEN, WHATSAPP_APP_SECRET
AGENT_PHONE
GOOGLE_CLIENT_EMAIL, GOOGLE_PRIVATE_KEY, GOOGLE_CALENDAR_ID
RESEND_API_KEY, EMAIL_FROM
JWT_SECRET (ou AUTH_DISABLED=true)
ADMIN_SECRET, APP_URL, WEBHOOK_URL
OPENAI_API_KEY (fallback Groq)
Dialer (optionnelles, les 4 TWILIO_* ensemble sinon fail fast) : TWILIO_ACCOUNT_SID,
TWILIO_AUTH_TOKEN, TWILIO_NUMBER_FR, TWILIO_NUMBER_UK, TWILIO_CLOSER_NUMBER,
TWILIO_WEBHOOK_BASE_URL (défaut APP_URL), DIALER_LLM (groq par défaut)

## Charte graphique

| Élément | Valeur |
|---------|--------|
| Fond | #0f1923 |
| Accent or | #D4AF37 |
| Texte | #EBE6DC |
| Texte secondaire | rgba(235,230,220,0.6) |
| Bordures | rgba(235,230,220,0.12) |
| Succès | #10B981 |
| Warning | #F59E0B |
| Erreur | #EF4444 |
| Font titres | Playfair Display |
| Font body | Inter |

## Contexte pilote

- Pilote : agence de l'oncle d'Arthur — pas encore démarré
- Meta Business : vérifié, token permanent actif
- Objectif : produit stable avant premier usage terrain
- Règle : finir et stabiliser avant d'ajouter des features
- Multi-tenancy : prévu, pas activé — agent_id nullable en prod
