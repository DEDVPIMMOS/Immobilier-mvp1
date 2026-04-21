# CONTEXTE COMPLET — Immobilier SaaS (pour Claude Web)

> Colle ce document entier en début de conversation avec Claude Web.
> Il contient tout ce qu'il faut pour travailler efficacement sur ce projet.

---

## 1. QUI, QUOI, POURQUOI

**Projet** : Plateforme SaaS IA pour agences immobilières françaises (haut de gamme).
**Utilisateur** : L'agent immobilier, sur le terrain, pendant ou après une visite.
**Douleur résolue** :
- MVP1 : Rédiger un CR après visite prend 20-30 min → l'IA le fait en 2 min
- MVP2 : Suivre 15-20 acquéreurs en parallèle sans rien oublier → CRM automatique alimenté par chaque visite

---

## 2. STACK TECHNIQUE

| Couche | Techno | Détail |
|--------|--------|--------|
| Backend | Node.js + Express | `server.js` (~3300 lignes), point d'entrée unique |
| Frontend | HTML/CSS/JS vanilla | Pas de framework. SPA à hash routing. |
| Base de données | Supabase (PostgreSQL) | Accès backend uniquement via `service_role` key |
| LLM | Groq `llama-3.3-70b-versatile` | Génération CRs + extraction structurée |
| Transcription longue | Deepgram (priorité) → AssemblyAI (fallback) | Visites 30-40 min |
| Transcription dictée | Groq Whisper | Dictées 60-90 sec |
| Audio | FFmpeg (fluent-ffmpeg) | Conversion → WAV mono 16kHz |
| Auth | JWT (jsonwebtoken) + bcrypt | `AUTH_DISABLED=true` en dev |
| Déploiement | Railway | Branch `mvp2` auto-déployée |
| Version control | GitHub | Branche active : `mvp2` |

**Dépendances npm principales** : express, multer, @supabase/supabase-js, fluent-ffmpeg, jsonwebtoken, bcrypt, openai (SDK utilisé pour Groq), resend, twilio, uuid, zod, dotenv

---

## 3. ARCHITECTURE FICHIERS

```
Immobilier-mvp1/
├── server.js                    ← Backend complet (NE PAS TOUCHER si tu es côté frontend)
├── routes/
│   └── mvp2.js                  ← Router Express MVP2 annexe (~1260 lignes)
├── services/
│   ├── auth.js                  ← hashPassword, verifyPassword, generateToken, verifyToken
│   └── magic-link.js            ← generateMagicToken, verifyMagicToken
├── validation/
│   └── mvp2-schemas.js          ← Schémas Zod pour validation routes MVP2
├── public/                      ← Servi statiquement par Express
│   ├── dashboard-frontend.html  ← SPA principale MVP2 (hash routing, 3 onglets)
│   ├── upload.html              ← Formulaire upload audio MVP1
│   ├── job.html                 ← Affichage CR généré
│   ├── biens.html               ← Liste des biens (page séparée legacy)
│   └── actions.html             ← Actions de suivi (page séparée)
├── storage/
│   └── audio/                   ← Fichiers audio temporaires (local)
├── docs/                        ← Documentation projet
├── tasks/
│   ├── todo.md                  ← Tâches en cours
│   └── lessons.md               ← Leçons apprises (à consulter avant de coder)
├── .env                         ← Variables d'environnement (jamais commité)
└── .env.example                 ← Template variables
```

---

## 4. VARIABLES D'ENVIRONNEMENT

```env
SUPABASE_URL=https://fiideudnmdeuwlmyhiut.supabase.co
SUPABASE_SERVICE_ROLE_KEY=...    # Obligatoire — bypass RLS côté backend
SUPABASE_ANON_KEY=...            # Fallback public (optionnel en dev)
GROQ_API_KEY=...                 # Obligatoire — LLM + dictée Whisper
ASSEMBLYAI_API_KEY=...           # Fallback transcription longue
DEEPGRAM_API_KEY=...             # Transcription longue (priorité)
AUTH_DISABLED=true               # Dev uniquement — désactive JWT
JWT_SECRET=...                   # Requis si AUTH_DISABLED absent
RESEND_API_KEY=...               # Envoi email CR vendeur (optionnel)
TWILIO_*=...                     # SMS relances (optionnel)
WEBHOOK_URL=...                  # Alerte acquéreur chaud score >= 8 (optionnel)
ADMIN_SECRET=...                 # Création agents via liens magiques
```

> ⚠️ Si `AUTH_DISABLED=true`, toutes les routes passent avec `req.agentId = null`.
> Si `JWT_SECRET` est vide ET `AUTH_DISABLED` absent → toutes les routes retournent 500.

---

## 5. BASE DE DONNÉES SUPABASE

### Tables principales

**`jobs`** — Une ligne = une visite enregistrée
```
id, status (UPLOADED→TRANSCRIBING→CLEANING→WRITING→DONE|FAILED),
audio_url, audio_duration_sec,
input_meta_json (JSONB) : { nom_proprietaire, adresse, nom_acquereur,
  acquereur_contact, acquereur_email, situation_familiale, mode,
  agent_signature, configuration_visite, style_agent },
transcript_raw, transcript_clean,
output_vendor, output_internal,          ← CRs générés
output_vendor_edited, output_internal_edited,  ← CRs édités manuellement
structured_output (JSONB),               ← Voir structure ci-dessous
agent_status (GENERATED|VALIDATED|MODIFIED|SENT),
bien_id, acquereur_id,                   ← FKs ajoutées en MVP2
agent_id, created_at
```

**`structured_output` (JSONB)** — Extraction IA par visite :
```json
{
  "profil_acheteur": { "type": "investisseur|résidence_principale|...", "situation": "..." },
  "profil_social": {
    "nb_adultes": 2, "nb_enfants": 1, "ages_enfants": [5],
    "composition_familiale": "couple", "situation_actuelle": "locataire",
    "profession_acheteur_principal": "cadre", "profession_conjoint": "infirmière",
    "motif_achat": "résidence_principale", "style_vie_detecte": "dynamique_urbain",
    "origine_geographique": "parisien"
  },
  "analyse_decision": {
    "intention_score": 8,      ← 1 à 10
    "confidence_level": "solide|fragile|hesitant",
    "priorites_acheteur": ["luminosité", "espace", "budget"]
  },
  "contraintes": {
    "dealbreakers": ["pas de parking"],
    "objections_negociables": [{ "type": "prix", "verbatim": "...", "severity": "high" }],
    "tolerances": { "prix_ideal": 450000, "prix_max_acceptable": 520000, "verbatim_prix": "..." }
  },
  "accroches_relance": {
    "points_forts": ["luminosité", "balcon", "quartier"],
    "verbatim_decisif": "C'est exactement ce qu'on cherche"
  },
  "action_immediate": { "type": "relance", "delai": "J+3", "argumentaire": "..." },
  "bien_adresse": "12 rue de la Paix, 75001 Paris",
  "acquereur_email": "thomas@email.com"
}
```

**`acquereurs`** — Une ligne = un acquéreur (identifié par email)
```
id, email, telephone, nom,
type_acheteur, situation_logement,
verbatim_prix, prix_ideal, prix_max,
intention_score (1-10), confidence_level,
statut_suivi (nouveau|en_suivi|chaud|a_relancer|froid|clos),
dealbreakers (JSONB array), objections (JSONB array),
points_forts (JSONB array), priorites (JSONB array),
profil_social (JSONB),
derniere_visite_id (FK→jobs), nombre_visites,
date_prochaine_relance, action_suggeree,
agent_id, created_at, updated_at
```

**`biens`** — Un bien = une adresse
```
id, adresse, agency_id, created_at
```

**`actions_suivi`** — Tâches de suivi générées par l'IA
```
id, acquereur_id (FK), bien_id (FK), job_id (FK),
type_action, delai, date_prevue, priorite (haute|normale|basse),
statut (a_faire|fait|annule),
argumentaire, objet_email_suggere,
created_at, updated_at
```

**`dossiers_ab`** — TABLE (pas view) : jointure acquéreur + bien + dernier job
```
acquereur_id, bien_id, dernier_job_id,
date_derniere_visite, nb_visites, agent_id
```

### Vues Supabase
- **`dossiers_ab`** (view dans certains contextes) : acquereur + dernier job + bien
- **`dashboard_priorites`** : acquereurs avec `priorite_visuelle` (Chaud/Tiède/Froid)
- **`v_dossiers_ab`** : variante enrichie

> ⚠️ `dossiers_ab` existe à la fois comme TABLE et comme VIEW selon la migration appliquée.
> Les routes utilisent la TABLE directement quand la VIEW cause des erreurs de colonnes.

### Tables secondaires
- `acquereur_score_history` — Historique évolution intention_score
- `acquereur_tags` — Tags libres sur acquéreurs
- `tags` — Référentiel tags
- `timeline_events` — Événements chronologiques d'un dossier
- `agents`, `agencies` — Auth et organisations

---

## 6. FLUX PRINCIPAL — VISITE COMPLÈTE

```
1. Agent remplit upload.html (nom proprio, adresse, nom acquéreur, email acquéreur)
2. POST /api/upload (multer) → fichier stocké storage/audio/{uuid}_original.{ext}
3. Supabase : INSERT jobs (status=UPLOADED) + upload bucket "audio"
4. setImmediate(convertToWav) → FFmpeg → WAV mono 16kHz
5. runTranscriptionPipeline() :
   a. updateJob status=TRANSCRIBING
   b. Deepgram → transcript_raw (fallback AssemblyAI si Deepgram échoue)
   c. updateJob status=CLEANING → nettoyage transcript
   d. updateJob status=WRITING
   e. generateStructuredReports(transcriptClean, meta) → Groq LLM
      → output_vendor + output_internal + structured_output
   f. updateJob status=DONE
   g. linkBienToJob() → crée/trouve bien par adresse, jobs.bien_id
   h. upsertAcquereurFromJob() → crée/màj acquéreur, jobs.acquereur_id
   i. ensureInitialAction() → crée action dans actions_suivi
6. Frontend redirige vers /job/:id
```

**Mode dictée** (60-90 sec) :
```
POST /api/upload (mode=dictee) ou POST /api/upload-dictation
→ Groq Whisper (transcription rapide)
→ extractDicteeCheckpoints() → bullets + checkpoints
→ output_vendor = output_internal = liste bullets
→ linkBienToJob + upsertAcquereurFromJob
```

---

## 7. ROUTES API COMPLÈTES

### MVP1 — À NE PAS CASSER

| Méthode | Route | Rôle |
|---------|-------|------|
| GET | `/` | Redirect → `/upload` |
| GET | `/upload` | Page formulaire upload |
| GET | `/job/:id` | Page résultat CR |
| GET | `/api/health` | État services (supabase/groq/deepgram/assemblyai) |
| POST | `/api/upload` | Upload audio → lance pipeline |
| POST | `/api/upload-dictation` | Dictée inline → analyse JSON immédiate |
| GET | `/api/job?job_id=xxx` | Détail job (status, outputs, structured_output) |
| POST | `/api/job/:id/validate` | Marquer job validé |
| POST | `/api/job/:id/regenerate` | Reformuler CR (vendor|internal|both) |
| POST | `/api/job/:id/send` | Simuler envoi CR |
| POST | `/api/job/:id/save-edited` | Sauvegarder éditions manuelles |

### MVP2 — Préfixe `/api/mvp2/`

| Méthode | Route | Rôle |
|---------|-------|------|
| GET | `/api/mvp2/acquereurs` | Liste acquéreurs enrichis (CRM) |
| GET | `/api/mvp2/acquereurs/export` | Export CSV acquéreurs |
| GET | `/api/mvp2/acquereur/:id` | Fiche complète acquéreur |
| GET | `/api/mvp2/acquereur/:id/tags` | Tags d'un acquéreur |
| POST | `/api/mvp2/acquereur/:id/tags` | Ajouter tag |
| GET | `/api/mvp2/acquereur/:id/score-history` | Historique score |
| GET | `/api/mvp2/biens` | Liste biens (nb_visites_30j, top acquéreur) |
| GET | `/api/mvp2/bien/:id` | Fiche bien |
| GET | `/api/mvp2/bien/:id/diagnostic` | Diagnostic IA d'un bien |
| GET | `/api/mvp2/bien/:id/cr-j7` | CR synthèse J+7 pour un bien |
| GET | `/api/mvp2/dossier/:id` | Dossier acquéreur+bien |
| PATCH | `/api/mvp2/dossier/:id` | Mettre à jour dossier |
| POST | `/api/mvp2/dossier/:id/event` | Ajouter événement timeline |
| GET | `/api/mvp2/dossier/:id/timeline` | Timeline dossier |
| GET | `/api/mvp2/actions` | Liste actions de suivi |
| PATCH | `/api/mvp2/action/:id` | Marquer action fait/annulé |
| GET | `/api/mvp2/diagnostic` | Diagnostic IA global (acquéreur) |
| GET | `/api/mvp2/stats` | Stats globales |
| GET | `/api/mvp2/analytics` | Analytics détaillées |
| GET | `/api/mvp2/priorites` | Acquéreurs classés par priorité |
| GET | `/api/mvp2/predictions/:acquereur_id` | Prédictions IA |
| GET | `/api/mvp2/recommendations/:acquereur_id` | Recommandations IA |
| GET | `/api/mvp2/tags` | Référentiel tags |
| POST | `/api/mvp2/backfill-acquereur-ids` | Migration : lie jobs aux acquéreurs |
| POST | `/api/mvp2/seed-action` | Créer action manuelle |

### Auth

| Méthode | Route | Rôle |
|---------|-------|------|
| POST | `/api/auth/register` | Créer compte agent |
| POST | `/api/auth/login` | Connexion → JWT |
| GET | `/api/auth/me` | Profil agent connecté |
| POST | `/api/auth/logout` | Déconnexion |
| GET | `/api/auth/magic-login` | Lien magique (admin) |
| POST | `/api/auth/set-password` | Définir mot de passe |
| POST | `/api/admin/create-agent` | Créer agent (admin) |

---

## 8. FONCTIONS CLÉS server.js

| Fonction | Rôle |
|----------|------|
| `convertToWav(input, output, jobId, orig)` | FFmpeg → WAV mono 16kHz, puis lance pipeline |
| `runTranscriptionPipeline(jobId, wavPath, ...)` | Chef d'orchestre : transcription → LLM → DONE |
| `generateStructuredReports(transcript, metaLine, meta)` | Appel Groq → CR vendeur + CR interne + structured_output |
| `transcribeWithDeepgram(audioPath)` | Transcription longue (priorité) |
| `transcribeWithAssemblyAI(wavPath, orig)` | Upload + polling (fallback) |
| `transcribeWithGroqWhisper(audioPath)` | Dictée rapide |
| `analyzeDictation(transcript)` | Analyse JSON inline (dictée sans job) |
| `extractDicteeCheckpoints(transcript, meta)` | Bullets + checkpoints pour mode dictée job |
| `upsertAcquereurFromJob(jobId, structuredOutput, meta)` | Crée ou màj acquéreur depuis un job DONE |
| `linkBienToJob(jobId, meta)` | Crée ou trouve bien par adresse, update jobs.bien_id |
| `ensureInitialAction(jobId)` | Crée l'action de suivi initiale dans actions_suivi |
| `updateJob(jobId, data)` | Mise à jour Supabase (ou mémoire si pas de Supabase) |
| `calculateNextDate(delai)` | Convertit "J+3" → date ISO |
| `requireAuth(req, res, next)` | Middleware auth (skip si AUTH_DISABLED=true) |
| `mustHaveAgent(req, res, next)` | Vérifie req.agentId (skip si AUTH_DISABLED) |
| `mergeLists(existing, incoming)` | Merge sans doublons (dealbreakers, objections...) |
| `parseStructuredResponse(raw)` | Parse réponse JSON du LLM (résistant aux erreurs) |
| `withRetry(fn, maxAttempts)` | Retry avec backoff exponentiel |

---

## 9. DASHBOARD MVP2 — dashboard-frontend.html

SPA à hash routing. 3 onglets :

**Onglet Actions** (`#/actions`)
- Todo list des actions de suivi (`actions_suivi`)
- Filtres par date, priorité, statut
- PATCH `/api/mvp2/action/:id` pour marquer fait/annulé

**Onglet Acquéreurs** (`#/acquereurs`)
- Table CRM : nom, email, score, statut, dernier bien visité, date relance
- Badge Chaud (≥8) / Tiède (5-7) / Froid (<5)
- Clic → détail acquéreur avec historique visites, CRs, points forts/objections

**Onglet Biens** (`#/biens`)
- Liste biens avec nb visites 30j, top acquéreur intéressé
- Clic → fiche bien avec acquéreurs qui l'ont visité

**Routing frontend** :
```js
#/actions              → liste actions
#/acquereurs           → liste CRM
#/acquereurs/:id       → détail acquéreur
#/biens                → liste biens
#/biens/:id            → détail bien
#/dossier/:acqId/:bienId → dossier acquéreur+bien
```

**API_BASE** :
```js
// localhost ou IP privée → serveur local
// autre → Railway production
const _isLocal = location.hostname === 'localhost'
  || /^192\.168\./.test(location.hostname) || ...;
const API_BASE = _isLocal ? '/api/mvp2' : 'https://immobilier-mvp2-production-production.up.railway.app/api/mvp2';
```

---

## 10. CONVENTIONS DE CODE

- Commentaires en **français**
- Variables/fonctions en **camelCase anglais**
- Pas d'abstraction prématurée : 3 lignes similaires < extraction fonction
- Pas de gradients violets, pas de shadcn sans customisation
- Toujours vérifier qu'une route existe avant d'y brancher du frontend (curl)
- Préfixe routes MVP2 : `/api/mvp2/...` (jamais `/api/...` seul pour MVP2)

---

## 11. DESIGN UI

```css
--toit-bg: #2A3A4F       /* Fond principal (bleu nuit) */
--toit-text: #EBE6DC     /* Texte principal (crème) */
--toit-accent: #D4AF37   /* Accent (or) */
```
- Font titres : **Playfair Display** (Google Fonts)
- Font corps : `system-ui / -apple-system`
- Style : sobre, professionnel, immobilier haut de gamme
- Mobile-first

---

## 12. PARTAGE DU TRAVAIL (équipe)

| Développeur | Fichiers |
|-------------|----------|
| Joachim | `server.js`, `public/dashboard-frontend.html` |
| Autre dev | `public/upload.html`, `public/actions.html`, `public/biens.html` |

**Règle d'or début de session** :
```bash
git pull origin mvp2
npm start
```

---

## 13. BUGS CONNUS / POINTS D'ATTENTION

1. **`jobs.bien_id` souvent NULL** si l'adresse n'était pas remplie lors de l'upload → ne jamais générer un lien vers une route `:id` sans vérifier que l'ID est un UUID valide (`/^[0-9a-f-]{36}$/i`)
2. **`dossiers_ab`** : existe comme TABLE et comme VIEW selon la migration → vérifier avec `\d dossiers_ab` en cas de colonne manquante
3. **JWT_SECRET vide** → toutes les routes retournent 500 même avec `AUTH_DISABLED=true` (si le middleware ne check pas dans le bon ordre) → solution : toujours mettre `AUTH_DISABLED=true` ET un `JWT_SECRET` factice en dev
4. **Safari/iPhone** : MediaRecorder produit du MP4 — déjà géré dans le code
5. **Groq rate limit** : si 429, le pipeline reessaie avec `withRetry()` (4 tentatives, backoff exponentiel)
6. **Transcription > 25 000 chars** : troncature début+fin automatique avant envoi au LLM

---

## 14. DONNÉES RÉELLES EN BASE (état actuel)

- 4 acquéreurs actifs
- 4 biens
- 4 dossiers_ab (backfill effectué)
- ~10 jobs DONE

---

*Généré le 2026-03-04 — À fournir à Claude Web en début de conversation.*
