# CLAUDE.md — ImmOS MVP2

> **PREMIER REFLEXE** : lis `docs/ROUTING.md` pour identifier le bon skill avant de toucher quoi que ce soit.

ImmOS : suite 3 logiciels pour agences immo haut de gamme. Dictée vocale → CR auto → CRM intelligent → Matchmaker IA. Zéro saisie manuelle.

Repo `github.com/Awtznator/Immobilier-mvp1` branche `mvp2` — Railway — Port 3000

## Pilotage par skills

Table de routage complète : **`docs/ROUTING.md`**
Skills détaillés : **`docs/skills/*.md`** (un fichier par domaine, ~50 lignes max)

## Règles

- **Branche** : `mvp2` — toujours `git pull origin mvp2` avant de commencer
- **Fichier > 400 lignes** → découper avant d'y toucher
- **Ne jamais commit `.env`**
- **Un seul push à la fois** (Claude Code et OpenClaw alternent)
- **Frontend** : vanilla JS, `escHtml()` sur tout innerHTML, charte dans `public/CONTEXT.md`
- **Auth** : `AUTH_DISABLED=true` en local, JWT en prod
- **Score** : échelle 0-10, délais format "J+2"/"J+7"

## Collaborateurs

| | Claude Code | OpenClaw |
|---|---|---|
| **Fichiers** | `public/` (frontend) | `src/` (backend) |

## Documentation complète

Archive pré-restructuration : `docs/CLAUDE-archive-2026-04-05.md`
Schéma DB : `SCHEMA.md` — Changelog : `docs/changelog/` — Audits : `docs/reviews/`
