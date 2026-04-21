# ImmOS — CRM IA Immobilier

SaaS IA pour agences immobilières haut de gamme françaises.

## 🚀 Stack

- **Backend** : Node.js / Express
- **Frontend** : HTML vanilla (pas de framework)
- **Base de données** : Supabase (PostgreSQL)
- **IA** : Groq (llama-3.3-70b)
- **Speech-to-text** : Deepgram (Nova-2) + AssemblyAI (fallback)
- **Déploiement** : Railway (auto-deploy sur push main)

## 📁 Structure projet

```
immos/
├── src/                     # Code modulaire (Phase 2 refacto)
│   ├── middleware/
│   │   └── auth.js          # requireAuth, mustHaveAgent
│   ├── routes/
│   │   ├── auth.js          # Routes /api/auth/*
│   │   ├── health.js        # Health checks
│   │   ├── upload.js        # Upload audio (placeholder)
│   │   └── mvp2.js          # Routes CRM (placeholder)
│   ├── services/
│   │   ├── transcription.js # Deepgram, AssemblyAI, Groq Whisper
│   │   ├── llm.js           # Génération CR, relances
│   │   └── job-pipeline.js  # Pipeline jobs (placeholder)
│   └── utils/
│       ├── date.js          # Helpers dates/délais
│       ├── score.js         # Scoring acquéreurs
│       └── retry.js         # Retry logic avec backoff
├── services/                # Services legacy (pré-refacto)
│   ├── auth.js              # Hash password, JWT
│   ├── magic-link.js        # Magic links 24h
│   ├── email.js             # Envoi emails
│   └── sms.js               # Envoi SMS
├── validation/
│   └── mvp2-schemas.js      # Schemas Zod
├── public/                  # Frontend HTML/CSS/JS
├── storage/audio/           # Fichiers audio locaux
├── data/                    # Données temporaires
├── server.js                # Point d'entrée Express (3567 lignes)
├── package.json
└── Dockerfile
```

## 🔧 Installation

```bash
npm install
cp .env.example .env
# Remplir les clés API dans .env
npm start
```

## 🌐 Endpoints principaux

### Auth
- `POST /api/auth/register` — Inscription
- `POST /api/auth/login` — Connexion
- `GET /api/auth/me` — Profil agent
- `GET /api/auth/magic-login?token=xxx` — Magic link

### Upload
- `POST /api/upload` — Upload audio + génération CR
- `POST /api/upload-dictation` — Dictée rapide (< 90s)

### Jobs
- `GET /api/job?job_id=xxx` — Statut job
- `POST /api/job/:id/validate` — Valider CR
- `POST /api/job/:id/regenerate` — Regénérer CR

### CRM (MVP2)
- `GET /api/mvp2/acquereurs` — Liste dossiers
- `GET /api/mvp2/dossier/:id` — Détail dossier
- `POST /api/mvp2/generer-relance` — Relance personnalisée
- `GET /api/mvp2/stats` — Statistiques

## 🧪 Tests

```bash
npm test
```

## 📦 Déploiement

Push sur `main` → Railway auto-deploy

## 📚 Documentation

**Voir [DOCS.md](DOCS.md) pour navigation complète.**

### Essentiels
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** — Architecture système & pipeline
- **[docs/RELANCES_INTELLIGENTES.md](docs/RELANCES_INTELLIGENTES.md)** — Scoring & relances
- **[docs/PHASE2_RAPPORT_FINAL.md](docs/PHASE2_RAPPORT_FINAL.md)** — Refacto Phase 2

### API
- **[docs/api/API_MVP2_FRONTEND.md](docs/api/API_MVP2_FRONTEND.md)** — Routes CRM complètes

### Guides
- **[docs/guides/GUIDE_MIGRATION_MVP2.md](docs/guides/GUIDE_MIGRATION_MVP2.md)** — Migration MVP1→MVP2
- **[CONTRIBUTING.md](CONTRIBUTING.md)** — Conventions de code & workflow
- **[CHANGELOG.md](CHANGELOG.md)** — Historique des versions

## 🔒 Sécurité

- Authentification JWT (HS256)
- RLS Supabase par agent_id
- Magic links 24h expiration
- Pas de logs sensibles en production

## 👥 Contributeurs

Arthur & Joachim

---

**Version** : MVP2 (Mars 2026)
