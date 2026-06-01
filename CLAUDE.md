# ImmOS — Outil IA analyse d'appels commerciaux B2B | Node/Express Supabase Groq Deepgram WhatsApp | mvp2 | Railway:3000

## Avant toute tâche : lis CONTEXT.md puis SKILL.md du module cible. Rien d'autre.

| Domaine                            | Chemin                  |
|------------------------------------|-------------------------|
| Analyse appels + feedback coaching | src/modules/calls/      |
| WhatsApp audio webhook             | src/modules/whatsapp/   |
| Transcription Deepgram pipeline    | src/modules/pipeline/   |
| Prospects scoring LOCAM            | src/modules/crm/        |
| Briefing matin liste prospects     | src/modules/cron/       |
| Auth JWT agents admin              | src/modules/auth/       |
| Stats KPIs appels                  | src/modules/analytics/  |
| Pages HTML CSS interface           | public/                 |
| Supabase tables migrations         | db/ + SCHEMA.md         |

Regles : fichier < 400 lignes | 1 tache = 1 module = 1 commit | CONTEXT.md a jour apres chaque tache
Skills operationnels : docs/skills/ops-*.md

## Contexte projet
Lis toujours ces fichiers au debut de chaque session :
- ./brain/01-tech/bugs-actifs.md
- ./brain/00-product/decisions.md
- ./TODO.md

## Mise a jour Obsidian
Apres chaque tache terminee et commitee, mets automatiquement a jour :
- ./brain/01-tech/bugs-actifs.md (si bug fixe)
- ./brain/00-product/decisions.md (si decision prise)
- ./TODO.md (cocher la tache comme faite)
Sans que je te le demande — fais-le systematiquement avant de terminer la session.
Workflow Git obligatoire : ne jamais pusher sur mvp2 directement.
Toujours creer une branche feature/[nom-tache] depuis mvp2,
pusher dessus, puis ouvrir une PR vers mvp2 via `gh pr create
--base mvp2 --title "[nom-tache]" --body ""` en fin de session.
