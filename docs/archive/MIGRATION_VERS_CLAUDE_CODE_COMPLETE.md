# MIGRATION COMPLÈTE VERS CLAUDE CODE — Document référence Immoilier

**Date** : Février 2025  
**Objectif** : Document unique et exhaustif pour reprendre le projet dans Claude Code sans aucune perte de contexte.

---

## COMMENT UTILISER CE DOCUMENT

1. Ouvrir Claude Code sur le workspace `immoilier_mvp_1` (ou worktree actif : `pea` / `niv`).
2. Coller l’**intégralité** de ce fichier dans la première conversation ou dans le brief du projet.
3. Ce document contient tout : identité, stack, flux, schéma DB, routes, correctifs, problèmes connus, idées d’avancement, annexes techniques.

---

# PARTIE 1 — IDENTITÉ & ÉQUIPE

## Projet

| Champ | Valeur |
|-------|--------|
| **Nom** | Immoilier MVP (immoilier mvp 1) |
| **Type** | Application web Node.js/Express pour agences immobilières |
| **Fonction** | Agent enregistre visite (30–40 min) ou dictée rapide (60–90 s) → upload audio → transcription → LLM → 2 CR (vendeur + interne) → suivi acquéreurs |
| **Chemin workspace** | `/Users/joachim/.cursor/worktrees/immoilier_mvp_1/<worktree>` |

## Équipe

- **Joachim** = seul (boss + dev)
- **Associé** = parti sur un autre projet
- **IA** : Cursor → migration vers Claude Code

## Worktrees Git

| Worktree | Statut | Contenu principal |
|----------|--------|-------------------|
| **pea** | Worktree actuel | Auth agents, API MVP2 complète, tags, timeline, dossier, predictions. Groq hardcodé. |
| **niv** | Principal (selon doc) | PROMPT 1 V2, callLLMChat, dashboard-frontend, switch LLM partiel |
| **cji** | — | Contient MIGRATION_VERS_CLAUDE_CODE.md (version antérieure) |
| **lav** | — | PROMPT 1 V2 implémenté |
| **jyk** | — | Même structure que pea (auth, MVP2 complet) |
| **ahp, bns, nbf, gjc, try, qtk, slt** | Désynchronisés | Ne pas utiliser |

**Règle** : Toujours vérifier le worktree actif avant modification (`git worktree list`).

---

# PARTIE 2 — STACK TECHNIQUE

## Composants

| Composant | Technologie |
|-----------|-------------|
| Backend | Node.js + Express |
| Base de données | Supabase (PostgreSQL) |
| Storage audio | Supabase bucket `audio` + local `storage/audio/` |
| Transcription visite longue | Deepgram (priorité) → AssemblyAI (fallback) |
| Transcription dictée | Groq Whisper (`/audio/transcriptions`) |
| LLM | Groq (`llama-3.3-70b-versatile`) — switch Together AI prévu (niv) |
| Audio | FFmpeg (fluent-ffmpeg, ffmpeg-static) — conversion WAV mono 16 kHz |
| Auth | JWT (bcrypt, jsonwebtoken) — table `agents` |
| Validation | Zod (`validation/mvp2-schemas.js`) |
| Déploiement | Railway (nixpacks.toml, deploy.sh) |

## Variables d’environnement (.env)

```env
# Supabase (obligatoire)
SUPABASE_URL=https://xxxxx.supabase.co
SUPABASE_ANON_KEY=xxx
SUPABASE_SERVICE_ROLE_KEY=xxx

# Transcription
DEEPGRAM_API_KEY=xxx
ASSEMBLYAI_API_KEY=xxx

# LLM + dictée Whisper
GROQ_API_KEY=xxx

# Auth
JWT_SECRET=xxx
AUTH_DISABLED=true   # dev : désactiver auth
APP_URL=https://xxx  # liens magiques

# Optionnel
WEBHOOK_URL=
RESEND_API_KEY=
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
ADMIN_SECRET=
```

---

# PARTIE 3 — STRUCTURE FICHIERS (pea)

```
server.js                 # Backend ~3100 lignes
public/
  upload.html
  dashboard.html
  job.html
  dossier-ab.html
  actions.html
  login.html
  register.html
validation/
  mvp2-schemas.js
services/
  auth.js
  magic-link.js
  email.js
  sms.js
docs/
  MIGRATION_VERS_CLAUDE_CODE_COMPLETE.md   # CE FICHIER
  schema_dump.sql
  MIGRATION_MVP2_MINIMAL.sql
  MIGRATION_MVP2_TOUT_EN_UN.sql
  ADD_AUTH_SYSTEM.sql
  ADD_TAGS_SYSTEM.sql
  ADD_DOSSIERS_AB_TIMELINE.sql
  SNAPSHOT_MVP2_FINAL.md
  CONTEXTE_COMPLET_CLAUDE.md
  API_MVP2_FRONTEND.md
scripts/
  init-db.js
  demo-prep.sh
  verify-prod.sh
```

---

# PARTIE 4 — FLUX FONCTIONNELS

## 4.1 Mode Visite complète (30–40 min)

1. `POST /api/upload` (multer) → fichier `storage/audio/{uuid}_original.{ext}`
2. Supabase : insert `jobs` (status=UPLOADED) + bucket `audio`
3. `setImmediate(convertToWav)` → WAV mono 16 kHz
4. `setImmediate(runTranscriptionPipeline)` :
   - Deepgram (ou AssemblyAI) → `transcript_raw`, `transcript_clean`
   - Groq LLM → `output_vendor`, `output_internal`, `structured_output`
   - `updateJob` DONE
   - `linkBienToJob` (créer/rechercher bien par adresse → `jobs.bien_id`)
   - `upsertAcquereurFromJob` (créer/màj acquéreur → `jobs.acquereur_id`)
   - `ensureInitialAction` (créer action dans `actions_suivi`)

**Statuts** : `UPLOADED` → `TRANSCRIBING` → `CLEANING` → `WRITING` → `DONE` (ou `FAILED`)

## 4.2 Mode Dictée rapide (60–90 s)

**A — Inline (pas de job)** : `POST /api/upload-dictation` → Whisper + `analyzeDictation` → retour `{ transcript, analysis, checklist }`

**B — Job complet** : Toggle "Mode Dictée" → enregistrement → formulaire pré-rempli → `POST /api/upload` avec `mode=dictee`, `type=dictee` → pipeline détecte `meta.mode === 'dictee'` → Whisper + `extractDicteeCheckpoints` → bullets → DONE → `linkBienToJob`, `upsertAcquereurFromJob`, `ensureInitialAction`

---

# PARTIE 5 — SCHÉMA BASE DE DONNÉES

## Tables principales

| Table | Colonnes clés |
|-------|---------------|
| **agents** | id, email, password_hash, nom, telephone, agence_nom |
| **jobs** | id, status, audio_url, input_meta_json, transcript_raw/clean, output_vendor/internal, structured_output, bien_id, acquereur_id, agent_id |
| **acquereurs** | id, email, telephone, nom, intention_score, derniere_visite_id, agent_id |
| **biens** | id, adresse, agent_id |
| **actions_suivi** | id, acquereur_id, bien_id, job_id, type_action, delai, date_prevue, statut, agent_id |
| **dossiers_ab** | Table OU Vue selon migration. Si table : acquereur_id, bien_id, agent_id, dernier_job_id, statut, points_forts, points_faibles |
| **timeline_events** | id, dossier_ab_id, type, date, job_id |
| **tags** / **acquereur_tags** | Système de tags sur acquéreurs |

## Vue dossiers_ab (mode minimal)

```sql
SELECT a.id AS acquereur_id, a.nom AS acquereur_nom, a.email, a.intention_score,
  b.id AS bien_id, b.adresse AS bien_adresse, j.id AS dernier_job_id,
  j.output_vendor AS cr_vendeur, j.output_internal AS cr_interne, j.created_at AS derniere_visite_at
FROM acquereurs a
LEFT JOIN jobs j ON j.id = a.derniere_visite_id
LEFT JOIN biens b ON b.id = j.bien_id
WHERE a.derniere_visite_id IS NOT NULL;
```

## Liaisons (vérité terrain)

- **Job ↔ Acquéreur** : `upsertAcquereurFromJob()` après DONE, si `input_meta_json.acquereur_contact` ou `acquereur_email` non vide
- **Job ↔ Bien** : `linkBienToJob()` après DONE, depuis `input_meta_json.adresse`
- **dossiers_ab** : VUE (mode minimal) ou TABLE (mode ADD_DOSSIERS_AB_TIMELINE)

---

# PARTIE 6 — ROUTES API

## Pages

| Méthode | Route | Fichier |
|---------|-------|---------|
| GET | `/`, `/upload` | upload.html |
| GET | `/job/:id` | job.html |
| GET | `/dashboard` | dashboard.html |
| GET | `/dossier-ab` | dossier-ab.html |
| GET | `/login`, `/register` | login.html, register.html |

## API Auth

| Méthode | Route |
|---------|-------|
| POST | `/api/auth/register` |
| POST | `/api/auth/login` |
| GET | `/api/auth/me` |
| POST | `/api/auth/logout` |
| GET | `/api/auth/magic-login` |
| POST | `/api/auth/set-password` |
| POST | `/api/admin/create-agent` |

## API Upload / Jobs

| Méthode | Route |
|---------|-------|
| POST | `/api/upload` |
| POST | `/api/upload-dictation` |
| GET | `/api/job?job_id=` |
| POST | `/api/job/:id/validate` |
| POST | `/api/job/:id/regenerate` |
| POST | `/api/job/:id/send` |
| POST | `/api/job/:id/save-edited` |

## API MVP2

| Méthode | Route |
|---------|-------|
| GET | `/api/mvp2/diagnostic` |
| GET | `/api/mvp2/actions?date=` |
| PATCH | `/api/mvp2/action/:id` |
| GET | `/api/mvp2/acquereurs` |
| GET | `/api/mvp2/acquereurs/export` |
| GET | `/api/mvp2/acquereur/:id` |
| GET | `/api/mvp2/acquereur/:id/score-history` |
| GET | `/api/mvp2/acquereur/:id/tags` |
| POST | `/api/mvp2/acquereur/:id/tags` |
| **GET** | **`/api/mvp2/biens`** — **ABSENT** (à créer pour onglet Biens) |
| GET | `/api/mvp2/bien/:id` |
| GET | `/api/mvp2/bien/:id/diagnostic` |
| GET | `/api/mvp2/bien/:id/cr-j7` |
| GET | `/api/mvp2/dossier/:id` |
| POST | `/api/mvp2/dossier/:id/event` |
| PATCH | `/api/mvp2/dossier/:id` |
| GET | `/api/mvp2/dossier/:id/timeline` |
| GET | `/api/mvp2/tags` |
| GET | `/api/mvp2/stats` |
| GET | `/api/mvp2/analytics` |
| GET | `/api/mvp2/priorites` |
| GET | `/api/mvp2/predictions/:acquereur_id` |
| GET | `/api/mvp2/recommendations/:acquereur_id` |
| POST | `/api/mvp2/backfill-acquereur-ids` |
| POST | `/api/mvp2/seed-action` |

---

# PARTIE 7 — CE QUI A ÉTÉ FAIT

## MVP1

- Upload audio, transcription Deepgram/AssemblyAI, dictée Groq Whisper
- LLM → CR vendeur + interne via Groq (STRUCTURED_SYSTEM)
- Pipeline UPLOADED → DONE
- `linkBienToJob`, `upsertAcquereurFromJob`
- Fallbacks : GET `/api/acquereurs` si vues SQL manquantes (fallback sur table acquereurs)
- Liens dashboard → `dossier-ab.html`

## MVP2

- API `/api/mvp2/*` complète (actions, acquereurs, bien/:id, dossier, tags, timeline, analytics, priorites, predictions, recommendations)
- Auth JWT + table `agents`, multi-agent (agent_id sur jobs, acquereurs, biens, actions_suivi)
- PATCH `/api/mvp2/action/:id` : Fait / Ignorer / Reporter → si Fait, création auto action J+7
- Tags sur acquéreurs, timeline events
- `ensureInitialAction` : création action dans `actions_suivi` après job DONE

## Champs formulaire upload (input_meta_json)

- `nom_proprietaire`, `adresse`, `nom_acquereur`, `acquereur_contact` (→ acquereur_email)
- `situation_familiale`, `profil_profession`, `profil_organisation_familiale`
- `style_agent`, `agent_signature`, `configuration_visite`
- `type`, `mode` (visite | dictee), `prix` (PROMPT 1 V2 dans niv)

## Correctifs à préserver

- **Acquéreur/Bien** : créés après DONE via `linkBienToJob` et `upsertAcquereurFromJob`. (Alternative évoquée : créer dès l’upload pour éviter "Aucun" dans le dashboard ; pas implémenté dans pea)
- **Fallbacks** : si `dossiers_ab` ou `dossiers_ab_enrichis` n’existent pas, fallback sur `dossiers_ab` (vue) ou `dossier_ab` (table)
- **AUTH_DISABLED** : en dev, bypass auth pour tester sans token

---

# PARTIE 8 — PROBLÈMES À RÉGLER

1. **Route `/api/mvp2/biens`** : absente → onglet Biens peut échouer si frontend l’appelle.
2. **Switch LLM** : Groq hardcodé partout. Dans niv : `callLLMChat()`, `LLM_BASE_URL`, `LLM_API_KEY`. À migrer vers pea (ou inverser selon worktree principal).
3. **Acquéreurs "Aucun"** : si migration SQL pas exécutée ou si `acquereur_contact` vide à l’upload → backfill `/api/mvp2/backfill-acquereur-ids`.
4. **PROMPT 1 V2** : niv a ANALYSE_PROMPT + schéma JSON strict. pea utilise encore STRUCTURED_SYSTEM.
5. **PROMPT 2 V2** (dictée) et **PROMPT 3 V2** (actions suivi) : non implémentés.
6. **Conflit schéma** : `ADD_DOSSIERS_AB_TIMELINE` crée table `dossiers_ab` ; `ADD_AUTH_SYSTEM` et `MIGRATION_MVP2_TOUT_EN_UN` créent vue `dossiers_ab`. Vérifier ordre migrations.
7. **Clés en dur** : server.js pea a des fallbacks avec clés API en dur (à retirer en prod).

---

# PARTIE 9 — IDÉES D’AVANCEMENT

## Court terme

- Ajouter `GET /api/mvp2/biens` : `from('biens').select('*').order('created_at', { ascending: false })`
- Implémenter switch LLM : `callLLMChat()`, variables `LLM_BASE_URL`, `LLM_API_KEY`
- Migrer PROMPT 1 V2 (ANALYSE_PROMPT) dans pea
- Nodemon : `"dev": "nodemon server.js"` dans `package.json`
- Retirer clés API en dur de server.js

## Moyen terme

- PROMPT 2 V2 (dictée) : `certains`, `probables`, `verifier`, `normalized`
- PROMPT 3 V2 (actions suivi) : `{{NOM_ACQUEREUR}}`, `{{SCORE}}`, `{{TEMPERATURE}}`, etc.
- Unifier frontend : dashboard principal vs mvp2 vs `dashboard-frontend.html` (niv)
- Créer acquéreur + bien dès l’upload (avant DONE) pour éviter "Aucun"
- .cursorignore : `node_modules/`, `dist/`, `build/`, `.cache/`, `*.log`, `uploads/`

## Long terme

- Garder Deepgram/Groq API tant que < 200 analyses/mois (~30–50 €/mois)
- Bascule Whisper local si > 500 analyses/mois + revenu stable
- Export PDF CR vendeur
- RLS Supabase pour accès direct frontend (multi-tenant strict)

---

# PARTIE 10 — RÈGLES POUR L’IA

1. Proposer avant d’éditer (sauf si "exécution sans rien dire")
2. Ne pas supprimer les correctifs acquéreurs (fallbacks, `ensureInitialAction`)
3. Vérifier le worktree actif avant modification
4. Schéma : `intention_score` (pas `score_intention`), `meta.adresse` (pas `body.adresse_bien`)
5. `dossiers_ab` = VUE dans migrations minimales, TABLE si ADD_DOSSIERS_AB_TIMELINE
6. Groq Whisper : laisser sur Groq (pas switch LLM pour `/audio/transcriptions`)

---

# PARTIE 11 — COMMANDES

```bash
cd /Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea
npm install
npm start   # ou npm run dev si nodemon configuré
```

- http://localhost:3000/upload
- http://localhost:3000/dashboard
- http://localhost:3000/api/health

**Démo** : `./scripts/demo-prep.sh` (serveur doit tourner sur 3000 ; backfill + seed + stats)

---

# ANNEXE A — PROMPT 1 V2 (ANALYSE_PROMPT, à migrer depuis niv)

Placeholders : `{{TRANSCRIPTION}}`, `{{ADRESSE_BIEN}}`, `{{NOM_VENDEUR}}`, `{{NOM_ACQUEREUR}}`, `{{SITUATION_FAMILIALE}}`, `{{PRIX_BIEN}}`

Schéma JSON : `meta`, `analyse` (profil_acquereur, reaction_visite avec intention_score/temperature, actions_suivi), `comptes_rendus` (vendeur, interne), `validation`

Groq : `response_format: { type: 'json_object' }`, `temperature: 0.1`, `max_tokens: 4000`

`parseStructuredResponse` doit gérer :
- Format actuel : `p.compte_rendu_vendeur`, `p.cr_vendeur`, `p.analyse_decision`
- Format V2 : `p.comptes_rendus?.vendeur` → `compte_rendu_vendeur`, `p.comptes_rendus?.interne` → `compte_rendu_interne`, `p.analyse?.reaction_visite?.intention_score` → `analyse_decision.intention_score`

---

# ANNEXE B — callLLMChat (switch LLM, à intégrer)

```javascript
const LLM_BASE_URL = (process.env.LLM_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, '');
const LLM_API_KEY = process.env.LLM_API_KEY || process.env.GROQ_API_KEY || '';
const LLM_MODEL = process.env.LLM_MODEL || 'llama-3.3-70b-versatile';

async function callLLMChat(messages, opts = {}) {
  if (!LLM_API_KEY) throw new Error('LLM_API_KEY (ou GROQ_API_KEY) requis.');
  const f = {
    method: 'POST',
    headers: { Authorization: `Bearer ${LLM_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: opts.model || LLM_MODEL,
      messages,
      temperature: opts.temperature ?? 0.2,
      max_tokens: opts.max_tokens ?? 2000,
      ...opts.extra
    })
  };
  if (opts.signal) f.signal = opts.signal;
  const res = await fetch(`${LLM_BASE_URL}/chat/completions`, f);
  if (!res.ok) throw new Error('LLM: ' + (await res.text()));
  return res.json();
}
```

Together AI : `LLM_BASE_URL=https://api.together.xyz/v1` + `LLM_API_KEY=<clé>`

**À remplacer** : tous les `fetch('https://api.groq.com/openai/v1/chat/completions', ...)` sauf Whisper.

---

# ANNEXE C — Points d’appel Groq (à migrer vers callLLMChat)

1. `generateStructuredReports` — tryGroq()
2. `analyzeDictation`
3. `reformulate` (POST /api/job/:id/regenerate)
4. `extractDicteeCheckpoints` (si LLM)
5. `GET /api/mvp2/bien/:id/diagnostic`
6. `GET /api/mvp2/bien/:id/cr-j7`

**Ne pas toucher** : `transcribeWithGroqWhisper` (endpoint `/audio/transcriptions`).

---

# ANNEXE D — Ordre des migrations SQL

1. `schema_dump.sql` (agencies, users, jobs, acquereurs)
2. `ADD_AUTH_SYSTEM.sql` (agents, agent_id)
3. `MIGRATION_MVP2_MINIMAL.sql` ou `MIGRATION_MVP2_TOUT_EN_UN.sql` (biens, actions_suivi, vues)
4. `FIX_ACTIONS_SUIVI_COLUMNS.sql` (si colonnes manquantes sur actions_suivi)
5. `ADD_UNIQUE_ACQUEREURS_EMAIL.sql` (contrainte UNIQUE acquereurs.email)
6. `ADD_TAGS_SYSTEM.sql` (tags, acquereur_tags)
7. `ADD_DOSSIERS_AB_TIMELINE.sql` (table dossiers_ab, timeline_events) — **attention** : peut confliter avec vue dossiers_ab existante

---

---

# ANNEXE E — Style / UI (à préserver)

- **Couleurs** : fond `#2A3A4F` (toit-bg), texte `#EBE6DC`, accent `#D4AF37` (or)
- **Police** : Playfair Display (titres), -apple-system (corps)
- **Boutons** : `linear-gradient(135deg, #D4AF37 0%, #C9A227 100%)` sur fond foncé
- **CSS vars** : `--toit-bg`, `--toit-text`, `--toit-accent`

---

# ANNEXE F — Règles métier Chaud/Tiède/Froid

| intention_score | Temperature | Priorité action |
|-----------------|-------------|-----------------|
| 8–10 | Chaud | haute |
| 5–7 | Tiède | normale |
| 1–4 | Froid | basse |

`calculatePriorite(score)` : score≥8 → `haute`, score≥5 → `normale`, sinon `basse`.  
Webhook : si score≥8 et `WEBHOOK_URL` défini → appel POST (alerte acquéreur chaud).

---

# ANNEXE G — structured_output (jobs)

```json
{
  "profil_acheteur": { "type", "situation", "profession_ou_activite", "famille", "maturite_recherche" },
  "analyse_decision": { "intention_score", "confidence_level", "priorites_acheteur", "mode_decision" },
  "contraintes": { "dealbreakers", "objections_negociables", "tolerances": { "prix_ideal", "prix_max_acceptable", "verbatim_prix" } },
  "accroches_relance": { "points_forts", "verbatim_decisif", "emotion_dominante" },
  "action_immediate": { "type", "delai", "argumentaire", "objet_email_suggere" }
}
```

---

# ANNEXE H — Migrations SQL additionnelles

- **FIX_ACTIONS_SUIVI_COLUMNS.sql** : si insert actions_suivi échoue (colonnes manquantes) — ADD COLUMN IF NOT EXISTS pour type_action, delai, date_prevue, statut, priorite, argumentaire, objet_email_suggere
- **ADD_UNIQUE_ACQUEREURS_EMAIL.sql** : contrainte UNIQUE sur acquereurs.email
- **Statut actions_suivi** : `a_faire` | `fait` | `ignoree`. Si PATCH statut= fait → création auto action J+7.

---

# ANNEXE I — Config techniques

- **Timeout req/res** : 600000 ms (10 min) — évite coupure Railway pendant transcription/LLM
- **Multer** : 500 MB max par fichier
- **cleanEnv** : retrait guillemets injectés par Railway sur les variables d’env

---

# ANNEXE J — Checklist premier jour (Claude Code)

1. Ouvrir le workspace `pea` (ou `niv` si c’est le worktree principal)
2. Vérifier `.env` : `SUPABASE_*`, `GROQ_API_KEY`, `DEEPGRAM_API_KEY`
3. `npm install` puis `npm start`
4. Tester : http://localhost:3000/upload → upload un fichier test
5. Tester : http://localhost:3000/api/health
6. Si acquéreurs vides : `curl -X POST http://localhost:3000/api/mvp2/backfill-acquereur-ids`
7. Si pas d’actions : `curl -X POST http://localhost:3000/api/mvp2/seed-action`

---

*Document généré pour migration Cursor → Claude Code. Février 2025. Worktree actif : pea.*
