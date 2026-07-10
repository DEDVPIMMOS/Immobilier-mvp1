# CLAUDE.md — Immos (assistant closing Snapss)

> **Tu lis ce fichier en tant qu’agent de développement.** Tu modifies le repo `mvp2`
> pour construire **Immos**, un agent WhatsApp qui aide Arthur (commercial chez Snapss)
> à closer plus. Tu n’es PAS Immos. Tu construis Immos.

**Stack repo** : Node.js / Express · **CommonJS** (`module.exports`, jamais `import`) ·
Supabase (PostgreSQL) · Groq · Deepgram · WhatsApp (Meta Business API v21) · Railway ·
Twilio (dialer, module `src/modules/dialer/`).

## Avant TOUTE tâche

1. Lis `CONTEXT.md` en entier.
1. Lis le `SKILL.md` (ou à défaut le `CONTEXT.md`) du module que tu vas toucher.
1. Lis le **code source réel** du module avant de l’éditer.
1. Ne lis aucune autre documentation : `docs/` et `docs/archive/` sont du legacy périmé.

## Carte des modules

|Domaine                         |Chemin                                                                 |État                                           |
|--------------------------------|-----------------------------------------------------------------------|-----------------------------------------------|
|Analyse appel + actions Snapss  |`src/modules/calls/`                                                   |**ACTIF** — squelette gardé, cerveau à réécrire|
|WhatsApp webhook + routing audio|`src/modules/whatsapp/`                                                |**ACTIF (partiel)** — voir CONTEXT             |
|Transcription Deepgram          |`src/modules/calls/transcribe.js`                                      |**ACTIF**                                      |
|Client Groq + fallback 70b→8b   |`src/shared/groq-client.js`                                            |**ACTIF**                                      |
|Brief matinal                   |`src/modules/cron/`                                                    |**À ADAPTER** — base réutilisable              |
|Auth JWT                        |`src/modules/auth/`                                                    |actif, mono-utilisateur (Arthur)               |
|Ingestion CRM Snapss            |*(à créer)*                                                            |**À CRÉER** — voir CONTEXT §Ingestion          |
|Stats / KPIs closing            |`src/modules/analytics/`                                               |à adapter après le cœur                        |
|Tables Supabase + migrations    |`db/`                                                                  |voir CONTEXT §Schéma                           |
|**TOUT LE RESTE**               |`crm/ leads/ matchmaker/ scoring/ relance/ import/ upload/ pipeline/ …`|**🚫 GELÉ — voir ci-dessous**                   |

## 🚫 Zone gelée — règle absolue

Le repo contient **trois couches** : (1) un CRM immobilier — la majorité du code,
(2) un ancien pivot “sites web + SEO en leasing” (Design-Me / LOCAM), (3) le pivot
**Snapss** — la seule couche vivante. Les couches 1 et 2 sont **gelées** :

- **Ne modifie jamais** un fichier de la zone gelée.
- **Ne t’en inspire jamais** comme modèle pour le code Snapss.
- **Ne réutilise** que l’infra explicitement listée “ACTIF” ci-dessus.
- Tout ce qui parle de `bien`, `acquéreur`, `dossier`, `visite`, `SEO`, `leasing`,
  `Design-Me`, `LOCAM` = legacy. À ignorer, pas à recycler.

Le nom **Immos**, le mot **immobilier** dans les URLs/repo et le ref Supabase sont du
**legacy de nommage**. Le produit n’a aucun rapport avec l’immobilier ni le SEO :
c’est un assistant de closing pour **Snapss** (fidélité B2B).

## Règles de travail

- 1 tâche = 1 module = 1 commit. Pas de “refais tout + ajoute X + corrige Y”.
- Fichier < 400 lignes.
- Mets `CONTEXT.md` à jour après chaque tâche.
- Code CommonJS : `module.exports`, fonctions (pas de classes).
- Demande validation avant de toucher au schéma Supabase ou aux remotes git.

## Règles critiques (détaillées dans CONTEXT)

- **Avant toute écriture dans le CRM Snapss** : valider que chaque valeur appartient
  à l’enum autorisé (statut, secteur, frein). Jamais écrire un statut hors menu.
- `calls.prospect_id` doit **toujours** être rempli (verrou mémoire — voir CONTEXT).
- Supabase : `.maybeSingle()` jamais `.single()` · UUID complet jamais `.like()` ·
  `MAX_TOKENS` Groq ≥ 8000 · `sanitizeForPrompt()` avant tout appel Groq.
- Deux remotes git (`origin` GitHub + `gitlab`). Push sur les deux.
