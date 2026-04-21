# Auth — Authentification JWT + admin + backfill
Login/register agents, magic links, admin création agents. Endpoints diagnostiques et backfill maintenance.

## Fichiers
| Fichier | Rôle | Lignes |
|---------|------|--------|
| auth.js | Register, login, magic link, set-password | 238 |
| admin.js | Diagnostic, backfill jobs/acquéreurs/dossiers, seed | 253 |
| index.js | Barrel export | 4 |

## Endpoints
| Méthode | Route | Description |
|---------|-------|-------------|
| POST | /api/auth/register | Inscription agent |
| POST | /api/auth/login | Connexion email/password |
| GET | /api/auth/me | Profil agent connecté |
| POST | /api/auth/logout | Déconnexion |
| GET | /api/auth/magic-login | Login via magic link |
| POST | /api/auth/set-password | Définir mot de passe |
| POST | /api/admin/create-agent | Admin : créer agent + magic link |
| GET | /api/mvp2/diagnostic | Diagnostic jobs/acquéreurs/actions |
| POST | /api/mvp2/backfill-job/:jobId | Enrichir job dictée |
| POST | /api/mvp2/backfill-dossiers-ab | Créer dossiers_ab manquants |
| POST | /api/mvp2/seed-action | Seed action test |
| POST | /api/mvp2/seed-acquereur | Seed acquéreur démo |

## Tables : agents, jobs, acquereurs, actions_suivi, dossiers_ab
## Env vars : JWT_SECRET, ADMIN_SECRET, APP_URL, AUTH_DISABLED, GROQ_API_KEY
## Dépend de : pipeline (enrichirStructuredOutputDictee, upsertAcquereurFromJob), shared, services/auth, services/magic-link, middleware/auth

## Changelog
- 69a52b4 refactor: restructuration modules — chaque dossier = un contexte isolé
