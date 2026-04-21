# CLAUDE.md — ImmOS MVP2

## Projet

ImmOS est une suite de 3 logiciels en circuit fermé pour agences immobilières haut de gamme françaises. Chaque logiciel alimente le suivant — le collaborateur ne saisit jamais rien manuellement.

**Logiciel 1 — Compte rendu automatique**
L'agent dicte son retour de visite en vocal (Web ou WhatsApp). ImmOS transcrit, génère deux CR (propriétaire + manager), extrait les signaux clés (freins, points forts, budget, urgence) et alimente automatiquement le CRM.

**Logiciel 2 — CRM intelligent**
Alimenté automatiquement par les données de la dictée :
- Dashboard "Actions du jour" : rappels et relances classés par priorité, générés automatiquement
- Dossiers AB (Acquéreur × Bien) : un dossier par couple, créé automatiquement, contenant timeline, signaux, score, prochain move conseillé
- Relances personnalisées : générées par Groq en ~10s, enrichies par Tavily (loyers du secteur, devis travaux, disponibilité parking…)
- Vue Biens : diagnostic IA "pourquoi ce bien ne se vend pas"
- Vue Acquéreurs : fiche complète, critères consolidés, historique

**Logiciel 3 — Matchmaker IA** *(non commencé)*
Prospection automatique sur les flux d'agences concurrentes. Depuis la fiche acquéreur, scan des annonces des autres agences du secteur, score de pertinence + justification par bien.

**Circuit fermé** : Dictée → données structurées → CRM alimenté → relances personnalisées → matchmaker. Zéro saisie manuelle.

**Contexte pilote** : Agence de l'oncle d'Arthur — première agence pilote.

- **Repo** : `github.com/Awtznator/Immobilier-mvp1`, branche `mvp2`
- **Déploiement** : Railway
- **Port** : 3000

## Flux métier principal

```
Agent fait une visite
  → Enregistre audio (Web upload OU vocal WhatsApp)
    → /api/upload ou WhatsApp webhook
      → Transcription (Deepgram Nova-2 / AssemblyAI)
        → Groq LLM (llama-3.3-70b, fallback 8b-instant) génère :
           • CR Vendeur (compte-rendu pour le propriétaire)
           • CR Manager (compte-rendu interne)
        → Upsert acquéreur + dossier AB + timeline event
          → Actions de relance auto-créées (J+2, J+7)
            → Agent exécute les relances (dashboard OU boutons WhatsApp)
              → Scoring agent par boutons WhatsApp (9/6/3)
```

## Module WhatsApp — LIVE

Le module WhatsApp est opérationnel via la WhatsApp Business API Meta.

### Fonctionnalités WhatsApp

| Statut | Feature | Description |
|--------|---------|-------------|
| ✅ | CR via vocal | Agent envoie un vocal → Deepgram transcrit → Groq génère CR → boutons |
| ✅ | Flow conversationnel | "nouvelle visite" → collecte adresse → nom acquéreur → nom proprio → vocal |
| ✅ | Persistance en base | Job + acquéreur + bien + dossier AB + actions créés automatiquement |
| ✅ | Scoring agent | Boutons post-CR : Coup de cœur (9/10), Intéressé (6/10), Poli/Perdu (3/10) |
| ✅ | Interrogation dossier | "Où en est Famille Moreau ?" → résumé structuré + boutons |
| ✅ | Relances auto | Scheduler toutes les 5min, génère relance Groq 8b, envoie boutons |
| ✅ | Assistant conversationnel | Catch-all IA pour tout message non structuré |
| ✅ | Fallback modèle | Si llama-3.3-70b timeout → retry auto avec 8b-instant |
| ✅ | Lien wa.me pré-rempli | generer-relance retourne lien_whatsapp, bouton frontend actif |
| ✅ | Briefing matin | Résumé quotidien envoyé via CRON (src/services/morning-briefing.js) |
| ✅ | Suivi proactif | Alerte si silence >3j sur dossier chaud (src/services/suivi-proactif.js) |
| ⏳ | Multi-agent | Routing par numéro de téléphone (actuellement hardcodé 1 agent) |

### Machine à états WhatsApp

```
idle → "nouvelle visite" → attente_adresse → attente_nom_acquereur
     → attente_nom_proprietaire → attente_vocal → generation_cr → idle
```

### Variables d'environnement WhatsApp
```
WHATSAPP_ACCESS_TOKEN
WHATSAPP_PHONE_NUMBER_ID
WHATSAPP_WEBHOOK_VERIFY_TOKEN
WHATSAPP_AGENT_PHONE          # Numéro agent pour briefing matin + suivi proactif
```

## Logique des relances IA (code actuel)

Endpoint : `POST /api/mvp2/dossier/:acqId/:bienId/generer-relance` (src/routes/dossiers-ab.js)

### Pipeline en 5 étapes

1. **Collecter le contexte** — acquereur, bien, dossier AB, `dictee_bullets` du dernier job, derniers events timeline
2. **Premier appel Groq** (llama-3.1-8b-instant) — planifier les recherches utiles et choisir ton/angle
3. **Recherches Tavily** — jusqu'à 4 requêtes en parallèle (loyers, travaux, marché…), timeout 5s chacune
4. **Second appel Groq** (llama-3.3-70b) — rédiger la relance finale avec les données terrain
5. **Retourner** la relance + métadonnées

### Règles du system prompt relance
- 80 à 150 mots max
- Ton selon indication : urgent / chaleureux / doux
- Intégrer les données Tavily de façon naturelle ("en expert"), jamais mentionner qu'on a cherché
- Commencer par le prénom si disponible
- Pas de "Bien cordialement" systématique
- Pas condescendant, pas insistant

## Backlog prioritaire

1. **Score évolutif dégradation temporelle** — score baisse si pas de contact depuis X jours (en cours, getAdjustedScore dans src/utils/score.js)
2. **Multi-agent WhatsApp** — routing par numéro, chaque agent reçoit ses propres relances/briefings (à faire)
3. **Détection conflit profil** — investisseur vs signaux famille → override auto (à faire)
4. **Section "À documenter"** — dossiers AB sans activité depuis 3j dans le dashboard (à faire)
5. **Matchmaker IA** — prospection automatique annonces concurrentes (non commencé)

## Stack

| Composant | Technologie |
|-----------|-------------|
| Backend | Node.js / Express — server.js (144 lignes) + modules src/ (~7 136 lignes) |
| Base de données | Supabase (PostgreSQL hébergé) |
| LLM | Groq (llama-3.3-70b, fallback llama-3.1-8b-instant) |
| Transcription | Deepgram Nova-2 / AssemblyAI |
| Recherche web | Tavily (enrichissement relances IA) |
| WhatsApp | WhatsApp Business API Meta (webhooks + messages + boutons) |
| Email | Resend |
| SMS | Twilio |
| Frontend | Vanilla HTML/JS (15 pages, pas de framework) |
| Auth | JWT (désactivé en dev : `AUTH_DISABLED=true`) |

## Commandes

```bash
# Démarrer le serveur
npm start          # ou: node server.js

# Dev avec auto-reload
npm run dev        # nodemon server.js

# Tests
npm test           # node --test tests/**/*.test.js

# Git (toujours pull avant de travailler)
git pull origin mvp2
```

## Architecture fichiers

```
server.js                              # 144 lignes — point d'entrée, middleware, mount routes, scheduler
src/
  config/supabase.js                   # Client Supabase (service_role)
  helpers.js                           # Utilitaires (extractFirstJSON, sanitizeForPrompt, groqFetch)
  middleware/auth.js                   # JWT middleware
  utils/date.js                        # parseDelaiToDate, isOverdue
  utils/score.js                       # deriveStatutFromScore, calculatePriorite
  utils/retry.js                       # Retry avec backoff
  services/
    pipeline.js                        # Pipeline transcription + LLM + orchestrateur (416 lignes)
    prompts.js                         # Prompts LLM, enums, parseStructuredResponse (223 lignes)
    db-upsert.js                       # Upsert acquéreur, lier bien, contre-visite (151 lignes)
    post-job-actions.js                # Actions post-job : relance, email, webhook, timeline (108 lignes)
    dictee-pipeline.js                 # Pipeline dictée : analyze, checkpoints, enrichir (104 lignes)
    llm.js                             # Abstraction Groq (analyzeDictation, genererRelance)
    transcription.js                   # Abstraction Deepgram/AssemblyAI
    relance-pipeline.js                # Pipeline relance IA (Groq ×2 + Tavily)
    job-pipeline.js                    # Pipeline jobs (stubs, TODO Phase 2.2)
    morning-briefing.js                # Briefing matin WhatsApp (151 lignes)
    suivi-proactif.js                  # Suivi proactif dossiers inactifs (183 lignes)
    whatsapp.js                        # Client WhatsApp Business API (sendTextMessage, sendQuickReplyButtons, downloadMedia)
    whatsapp-flows.js                  # Machine à états + handlePostVisitCR + handleButtonReply (380 lignes)
    whatsapp-agent.js                  # Assistant conversationnel IA catch-all (205 lignes)
    whatsapp-persist.js                # Persistance en base après CR WhatsApp (230 lignes)
    whatsapp-query.js                  # Interrogation dossier acquéreur (259 lignes)
    whatsapp-scheduler.js              # Scheduler relances auto toutes les 5min (222 lignes)
  routes/
    index.js                           # Agrège tous les routers
    pages.js                           # GET pages statiques
    health.js                          # GET /api/health + CRON endpoints
    auth.js                            # 8 endpoints auth
    upload.js                          # Upload + dictée + job CRUD
    actions.js                         # 6 endpoints actions/relances
    acquereurs.js                      # Routes acquéreurs principales (256 lignes)
    acquereurs-list.js                 # GET /api/mvp2/acquereurs — liste paginée (128 lignes)
    acquereurs-analytics.js            # prochain-move, critères consolidés, score-history (155 lignes)
    biens.js                           # 6 endpoints biens (376 lignes)
    dossiers-ab.js                     # Routes dossiers AB principales (199 lignes)
    dossier-situation.js               # POST update-situation — documenter + analyser (112 lignes)
    dossier-cr-suivi.js                # POST cr-suivi — CR vendeur J+12 (106 lignes) (469 lignes ⚠️ >400)
    analytics.js                       # Stats, search, weekly summary, predictions
    admin.js                           # Backfill, seed, diagnostic
    mvp2.js                            # Routes MVp2 complémentaires
    preferences.js                     # Préférences agent
    import.js                          # Import CSV : biens, acquéreurs, visites + enrichissement IA
    whatsapp.js                        # Webhooks WhatsApp (GET verify + POST messages)
public/
  dashboard-frontend.html              # Dashboard principal (Actions, Acquéreurs, Biens)
  upload.html                          # Upload audio / dictée
  dossier-ab.html                      # Dossier acquéreur × bien
  job.html                             # Détail job / CR
  actions.html                         # Actions du jour
  biens.html                           # Liste biens
  bien.html                            # Détail bien
  matchmaker.html                      # Matchmaker IA
  login.html / register.html           # Auth
  settings.html                        # Paramètres agent
  import.html                          # Migration CRM (import CSV 5 étapes)
  design-system.html                   # Référence palette ImmOS
  404.html                             # Page erreur
```

## Endpoints API

### Pages

| Méthode | Route | Description |
|---------|-------|-------------|
| GET | `/` | Redirige vers /upload |
| GET | `/upload` | Page upload audio |
| GET | `/job/:id` | Page détail job |
| GET | `/dashboard` | Page dashboard |
| GET | `/dossier-ab` | Page dossier acquéreur×bien |
| GET | `/mvp2` | Dashboard frontend principal |
| GET | `/settings` | Paramètres agent |
| GET | `/import` | Migration CRM (import CSV) |

### Auth

| Méthode | Route | Description |
|---------|-------|-------------|
| POST | `/api/auth/register` | Inscription agent |
| POST | `/api/auth/login` | Connexion email/password |
| GET | `/api/auth/me` | Profil agent connecté |
| GET | `/api/auth/magic-login` | Échange magic token → JWT |
| POST | `/api/auth/logout` | Logout |
| POST | `/api/auth/set-password` | Définir mot de passe |
| POST | `/api/admin/create-agent` | Admin : créer agent + magic link |

### Jobs & Upload

| Méthode | Route | Description |
|---------|-------|-------------|
| POST | `/api/upload` | Upload audio (async, multipart) |
| POST | `/api/upload-dictation` | Dictée rapide (inline CR) |
| POST | `/api/analyze` | Regénérer CRs depuis transcription existante |
| POST | `/api/analyze-chunk` | Analyser un chunk audio |
| POST | `/api/refine-cr` | Affiner ton du CR |
| GET | `/api/job` | Détails job |
| POST | `/api/job/:id/validate` | Valider job terminé |
| POST | `/api/job/:id/regenerate` | Regénérer CR avec instructions |
| POST | `/api/job/:id/send` | Envoyer CR |
| POST | `/api/job/:id/save-edited` | Sauvegarder CR édité |
| GET | `/api/acquereurs` | Legacy : liste dossiers AB |

### WhatsApp

| Méthode | Route | Description |
|---------|-------|-------------|
| GET | `/webhook/whatsapp` | Vérification Meta (challenge) |
| POST | `/webhook/whatsapp` | Réception messages entrants (audio, texte, boutons) |

### CRON (Railway scheduled jobs)

| Méthode | Route | Description |
|---------|-------|-------------|
| GET | `/api/cron/morning-briefing` | Briefing matin WhatsApp — résumé actions du jour |
| GET | `/api/cron/suivi-proactif` | Alerte dossiers chauds inactifs >3j |
| GET | `/api/cron/calendar-check` | Détecte visites terminées → WhatsApp agent |

### Actions

| Méthode | Route | Description |
|---------|-------|-------------|
| GET | `/api/mvp2/actions/count` | Nb actions en retard |
| GET | `/api/mvp2/actions` | Liste actions (filtres : date, acquereur_id, include_done) |
| GET | `/api/mvp2/actions/export` | Export CSV actions |
| POST | `/api/mvp2/action` | Créer action |
| PATCH | `/api/mvp2/action/:id` | Maj statut/date/resultat |
| DELETE | `/api/mvp2/action/:id` | Supprimer action |

### Acquéreurs

| Méthode | Route | Description |
|---------|-------|-------------|
| GET | `/api/mvp2/acquereurs` | Liste paginée enrichie |
| GET | `/api/mvp2/acquereurs/search` | Autocomplétion (q=) |
| GET | `/api/mvp2/acquereurs/export` | Export CSV |
| GET | `/api/mvp2/acquereur/:id` | Profil complet + historique + dossiers AB |
| PATCH | `/api/mvp2/acquereur/:id` | Maj champs (statut, budget, profil...) |
| GET | `/api/mvp2/acquereur/:id/tags` | Tags acquéreur |
| POST | `/api/mvp2/acquereur/:id/tags` | Ajouter tag |
| GET | `/api/mvp2/acquereur/:id/actions` | Actions liées |
| GET | `/api/mvp2/acquereur/:id/prochain-move` | IA : prochaine action (cache 1h) |
| GET | `/api/mvp2/acquereur/:id/criteres-consolides` | Critères agrégés depuis tous les jobs |
| GET | `/api/mvp2/acquereur/:id/score-history` | Historique score |
| GET | `/api/mvp2/acquereur/:id/matchmaker` | Matchmaker IA — biens compatibles |

### Biens

| Méthode | Route | Description |
|---------|-------|-------------|
| POST | `/api/mvp2/bien` | Créer bien (adresse unique) |
| GET | `/api/mvp2/biens` | Liste biens + stats |
| GET | `/api/mvp2/biens/stats` | KPIs biens (total, par statut) |
| GET | `/api/mvp2/bien/:id` | Détail bien |
| GET | `/api/mvp2/bien/:id/diagnostic` | Diagnostic IA (Groq) |
| GET | `/api/mvp2/bien/:id/cr-j7` | CR vendeur 7 derniers jours (Groq) |

### Dossiers AB

| Méthode | Route | Description |
|---------|-------|-------------|
| GET | `/api/mvp2/dossier/:id` | Dossier complet + timeline |
| POST | `/api/mvp2/dossier/:id/event` | Ajouter event timeline |
| PATCH | `/api/mvp2/dossier/:id` | Maj score/statut/points |
| GET | `/api/mvp2/dossier/:id/timeline` | Timeline events |
| GET | `/api/mvp2/dossier/:acqId/:bienId/timeline` | Timeline par acq+bien |
| GET | `/api/mvp2/dossier/:acqId/:bienId/crs` | CRs sauvegardés |
| POST | `/api/mvp2/dossier/:acqId/:bienId/timeline-event` | Ajouter event par acq+bien |
| POST | `/api/mvp2/dossier/:acqId/:bienId/generer-relance` | Relance IA (Groq ×2 + Tavily) |
| POST | `/api/mvp2/dossier/:acqId/:bienId/update-situation` | Documenter situation (texte/vocal) |
| POST | `/api/mvp2/dossier/:acqId/:bienId/cr-suivi` | CR vendeur de suivi J+12 |

### Analytics

| Méthode | Route | Description |
|---------|-------|-------------|
| GET | `/api/mvp2/stats` | KPIs dashboard |
| GET | `/api/mvp2/activity` | 15 derniers events |
| GET | `/api/mvp2/jobs` | Historique jobs paginé |
| GET | `/api/mvp2/tags` | Tous les tags |
| GET | `/api/mvp2/search` | Recherche globale |
| GET | `/api/mvp2/weekly-summary` | Résumé hebdo |
| GET | `/api/mvp2/analytics` | Données analytics |
| GET | `/api/mvp2/priorites` | Acquéreurs/actions prioritaires |
| GET | `/api/mvp2/predictions/:acquereur_id` | Prédictions score |
| GET | `/api/mvp2/recommendations/:acquereur_id` | Recommandations actions |
| POST | `/api/mvp2/analyze-response` | Analyser réponse acquéreur (Groq) |

### Préférences

| Méthode | Route | Description |
|---------|-------|-------------|
| GET | `/api/mvp2/preferences` | Lire préférences agent |
| PUT | `/api/mvp2/preferences` | Sauvegarder préférences |

### Import CSV (migration CRM)

| Méthode | Route | Description |
|---------|-------|-------------|
| POST | `/api/mvp2/import/biens` | Import batch de biens (skip doublons) |
| POST | `/api/mvp2/import/acquereurs` | Import batch d'acquéreurs (skip si nom vide) |
| POST | `/api/mvp2/import/visites` | Import visites → dossiers_ab + timeline + score |
| POST | `/api/mvp2/dossier/:id/enrich-import` | Enrichissement IA dossier (Groq) |

### Admin / Seed

| Méthode | Route | Description |
|---------|-------|-------------|
| GET | `/api/mvp2/diagnostic` | Debug : état des données |
| POST | `/api/mvp2/backfill-job/:jobId` | Enrichir job dictée |
| POST | `/api/mvp2/backfill-acquereur-ids` | Lier jobs → acquéreurs |
| POST | `/api/mvp2/jobs/:jobId/set-bien` | Associer bien à job |
| POST | `/api/mvp2/backfill-dossiers-ab` | Créer dossiers AB manquants |
| POST | `/api/mvp2/seed-action` | Créer action test |
| POST | `/api/mvp2/seed-acquereur` | Créer acquéreur (seed démo) |
| GET | `/api/files/audio/:filename` | Servir fichier audio (authentifié) |
| GET | `/api/health` | Health check |

## Structure Supabase

> Détail complet dans [SCHEMA.md](SCHEMA.md)

### Tables principales

| Table | Rôle |
|-------|------|
| `jobs` | Jobs de transcription audio (status, output_vendor, output_internal) |
| `acquereurs` | Fiche acquéreur (nom, contact, budget, intention_score 0-10) |
| `biens` | Biens immobiliers (adresse unique, prix, surface) |
| `dossiers_ab` | Relation acquéreur×bien (nb_visites, intention_score, statut) |
| `actions_suivi` | Actions de relance (type, date_prevue, statut: a_faire/fait/reporte/envoyee_wa/perdu) |
| `timeline_events` | Historique événements par dossier AB |
| `agents` | Agents immobiliers (auth, multi-tenant) |
| `tags` / `acquereur_tags` | Système de tags acquéreurs |

### Contraintes importantes
- `biens.adresse` : UNIQUE (code erreur PostgreSQL 23505 si doublon)
- `agent_id` sur toutes les tables (multi-tenant, nullable quand `AUTH_DISABLED=true`)
- `intention_score` : échelle **0-10** (pas 0-100)
- Format délais : **"J+2"**, **"J+7"** (jours calendaires)
- Scores agent WhatsApp : **9** (coup de cœur), **6** (intéressé), **3** (poli/perdu)

## Charte graphique ImmOS

| Élément | Valeur |
|---------|--------|
| Fond principal | `#0B0D10` (deep dark) |
| Surface / Cards | `#13161B` |
| Accent / Beige chaud | `#C9B88C` |
| Texte principal | `#E8E5DE` (crème) |
| Texte secondaire | `rgba(232,229,222,0.6)` |
| Bordures | `rgba(232,229,222,0.12)` |
| Succès | `#5BA87A` (vert) |
| Warning | `#D4A843` (orange) |
| Erreur | `#C75050` (rouge) |
| Font titres | `Cormorant Garamond` |
| Font body | `DM Sans` / `Inter` |
| Border-radius cards | `24px` |
| Border-radius boutons | `20px` |
| Border-radius inputs | `12px` |

> **Note** : `dossier-ab.html` utilise encore partiellement l'ancienne palette (#0f1923, #D4AF37, Playfair Display) dans certains composants inline.

## Règles pour Claude Code

### Code style frontend (HTML)
- **Vanilla JS** dans tous les fichiers HTML
- `var` + `function(){}` dans : `upload.html`, `biens.html`, `actions.html`, `dossier-ab.html`
- `const/let` + arrow functions OK dans : `dashboard-frontend.html`
- Template literals OK dans `dashboard-frontend.html` et `server.js`
- Toujours échapper données utilisateur avec `esc()` ou `escHtml()` avant innerHTML
- Pas de framework CSS — tout en vanilla inline ou `<style>`

### Auth
- `AUTH_DISABLED=true` en local → `req.agentId = null`
- En prod : JWT via `Authorization: Bearer <token>`
- Côté client : toujours passer `headers['Authorization'] = 'Bearer ' + localStorage.getItem('auth_token')`

### Variables d'environnement requises
```
SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY
GROQ_API_KEY, DEEPGRAM_API_KEY, ASSEMBLYAI_API_KEY
WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_WEBHOOK_VERIFY_TOKEN, WHATSAPP_AGENT_PHONE
WEBHOOK_URL (alertes acquéreurs chauds score >= 8)
RESEND_API_KEY, EMAIL_FROM
JWT_SECRET (ou AUTH_DISABLED=true)
ADMIN_SECRET, APP_URL
```

### Git workflow
- Branche active : `mvp2`
- **Toujours `git pull origin mvp2`** avant de commencer
- Un seul push à la fois — Claude Code et OpenClaw ne pushent pas en même temps
- Ne JAMAIS commit `.env`

### Règles de modification
- Si un fichier fait > 400 lignes → le découper avant d'y toucher
- Toujours git pull origin mvp2 avant de commencer
- Toujours git commit après un changement qui marche
- Préciser le fichier exact dans chaque prompt

## Bugs connus

### Confirmés actifs
1. ~~**Deux tables `dossiers_ab`**~~ — FIXÉ côté code. Migration SQL prête : `db/migrations/009-fix-timeline-fk.sql` (copie données, remappe FK timeline_events → dossiers_ab). **À exécuter manuellement dans Supabase SQL Editor.**
2. **Pas de colonne `statut` native dans `biens`** — `src/routes/biens.js:188` requête `biens.statut` qui n'existe pas dans le schéma. Le frontend affiche "Froid" par défaut.

### Corrigés récemment
- ~~`regenCount` undefined~~ → corrigé en `regenCountForTarget`
- ~~`CHUNK_DURATION_SEC` non déclaré~~ → déclaré `const CHUNK_DURATION_SEC = 600`
- ~~Timeline events column mismatch~~ → corrigé
- ~~`dossiers_ab_enrichis` jamais lue~~ → maintenant utilisée
- ~~`top_acquereur` type incohérent~~ → standardisé en 3 champs séparés
- ~~`output_internal` souvent NULL~~ → corrigé, tous les jobs ont output_internal rempli
- 2026-04-02 — Migration palette TOIT → ImmOS sur les 15 fichiers HTML (fond #0B0D10, accent #C9B88C, Cormorant Garamond)
- 2026-04-02 — Module WhatsApp complet : flow conversationnel, persistance, query dossier, assistant IA, scheduler relances, scoring agent, fallback modèle 8b-instant
- 2026-04-03 — Indicateur source score dans dossier-ab.html (Score agent ✓ / Score IA)
- 2026-04-03 — Bouton "Envoyer via WhatsApp" sur les relances dans dossier-ab.html (prêt pour lien_whatsapp backend)
- 2026-04-03 — Lien wa.me pré-rempli dans generer-relance (OpenClaw)
- 2026-04-03 — Suivi proactif WhatsApp + Briefing matin WhatsApp (OpenClaw)
- 2026-04-03 — CLAUDE.md mis à jour avec état réel du projet
- 2026-04-03 — Fix endpoint generer-relance cassé dans dossier-ab.html + fix 4 XSS (bien.html ×3, upload.html ×1)
- 2026-04-03 — Indicateur inactivité dans dossier-ab.html (>=14j orange, >=7j muted, prêt pour jours_inactif API)
- 2026-04-04 — CLAUDE.md scan complet : ajout morning-briefing, suivi-proactif, CRON endpoints, WHATSAPP_AGENT_PHONE, fichiers >400 lignes
- 2026-04-04 — Refactor pipeline.js (956→416 lignes) : extraction prompts.js, db-upsert.js, post-job-actions.js, dictee-pipeline.js
- 2026-04-04 — Google Calendar trigger — détecte visites terminées → WhatsApp agent (OpenClaw)
- 2026-04-04 — getAdjustedScore intégré dans endpoints dossier, acquereur, actions (OpenClaw)
- 2026-04-04 — Refactor acquereurs.js (604→256 lignes) : extraction acquereurs-list.js, acquereurs-analytics.js, suppression helpers dupliqués
- 2026-04-04 — Fix 3 bugs scoring WhatsApp : race condition (dossierAbId retourné directement), logging persist undefined, scoring vocal direct via extraction structured_output
- 2026-04-04 — Ajout identifiants_visite dans STRUCTURED_SYSTEM (nom_acquereur, bien_adresse, nom_proprietaire) pour extraction fiable en vocal direct
- 2026-04-04 — Fix UUID tronqué dans tous les boutons WhatsApp : UUID complet + .eq() au lieu de .like() (scoring, query_acq, relance, suivi)
- 2026-04-04 — Refactor dossiers-ab.js (469→199 lignes) : extraction dossier-situation.js, dossier-cr-suivi.js
- 2026-04-04 — Fix CR generation : MAX_TOKENS 6000→8000 + réparation JSON tronqué dans parseStructuredResponse
- 2026-04-04 — Review bugs originaux : dossier_ab sans s toujours dans actions.js:198, output_internal fixé, /crs fixé
- 2026-04-04 — seed-demo.html + POST /api/mvp2/seed-acquereur : injection données démo (5 biens, 8 acquéreurs, dossiers, actions)
- 2026-04-04 — dossier-ab.html affiche score_ajuste au lieu du brut, badge dégradation, gauge mise à jour
- 2026-04-05 — Fix 9 problèmes audit : rate limit generer-relance (2/min), biens.statut supprimé, validation inputs (contenu, instructions, PATCH), N+1 scheduler, var null cr-suivi, rate limit create-agent, catch vides loggés
- 2026-04-05 — Fix 7 problèmes MOYENNE : /files/audio authentifié, rate limit diagnostic+cr-j7, palette #D4AF37→#C9B88C dashboard, docs endpoints corrigés, emails anonymisés dans logs auth
- 2026-04-05 — Documentation complète : 75 endpoints listés dans CLAUDE.md, colonnes inutilisées documentées dans SCHEMA.md, 3ème email anonymisé auth.js
- 2026-04-05 — Fix seed-demo : route admin double préfixe, note_agent → action_suggeree (colonne existante), updated_at retiré de actions_suivi insert, test E2E seed OK (5 biens + 8 acq + actions créés)

> **Dernière mise à jour** : 2026-04-05

## Documentation

Le dossier `docs/` contient toute la documentation opérationnelle du projet :

```
docs/
  plans/            # Plans de features/bugfix/refactor AVANT de coder
  prompts/
    claude-code/    # Prompts pour Claude Code (fichiers public/)
    openclaw/       # Prompts pour OpenClaw (fichiers src/)
    templates/      # 4 templates : feature-backend, feature-frontend, bugfix, diagnostic
  reviews/          # Résultats d'audits et diagnostics
  changelog/        # Un fichier par jour de dev — commits classés par catégorie
```

**Workflow** : avant de coder une feature ou un fix, créer un plan dans `docs/plans/`. Utiliser les templates de `docs/prompts/templates/` pour formater les prompts. Après chaque journée de dev, mettre à jour le changelog.

## Collaborateurs

| | Claude Code | OpenClaw |
|---|---|---|
| **Fichiers** | `public/` (frontend) | `src/` (backend) |
| **Rôle** | Frontend, intégration, WhatsApp flows | Backend, pipeline IA, routes API |

- Les deux travaillent sur `mvp2` — toujours `git pull` avant chaque session
- Un seul push à la fois pour éviter les conflits
- server.js est le point d'entrée (~144 lignes) et importe tous les modules depuis `src/`
