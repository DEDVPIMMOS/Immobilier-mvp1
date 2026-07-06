# ImmOS — SaaS IA agences immo haut de gamme | Node/Express Supabase Groq Deepgram WhatsApp | mvp2 | Railway:3000

## Avant toute tâche : lis CONTEXT.md puis SKILL.md du module cible. Rien d'autre.

| Domaine | Chemin |
|---------|--------|
| WhatsApp vocal boutons webhook | src/modules/whatsapp/ |
| Transcription CR dictée Groq | src/modules/pipeline/ |
| Acquéreurs biens dossiers actions | src/modules/crm/ |
| Relances frein-first Tavily | src/modules/relance/ |
| Score dégradation intention | src/modules/scoring/ |
| Briefing suivi proactif calendrier | src/modules/cron/ |
| Import CSV migration CRM | src/modules/import/ |
| Pages HTML CSS interface | public/ |
| Auth JWT agents admin | src/modules/auth/ |
| Stats analytics KPIs | src/modules/analytics/ |
| Lead Intake email Postmark parsing | src/modules/leads/ |
| Matchmaker interne v2 scoring matching | src/modules/matchmaker/ |
| Upload photos WhatsApp Storage | src/modules/upload/ |
| Dialer Twilio appels closing snapss | src/modules/dialer/ |
| Supabase tables migrations | db/ + SCHEMA.md |

Règles : fichier < 400 lignes | 1 tâche = 1 module = 1 commit | CONTEXT.md à jour après chaque tâche
Skills opérationnels : docs/skills/ops-*.md

## Contexte projet
Lis toujours ces fichiers au début de chaque session :
- ./brain/01-tech/bugs-actifs.md
- ./brain/00-product/decisions.md
- ./TODO.md

## Mise à jour Obsidian
Après chaque tâche terminée et commitée, mets automatiquement à jour :
- ./brain/01-tech/bugs-actifs.md (si bug fixé)
- ./brain/00-product/decisions.md (si décision prise)
- ./TODO.md (cocher la tâche comme faite)
Sans que je te le demande — fais-le systématiquement avant de terminer la session.
Workflow Git obligatoire : ne jamais pusher sur mvp2 directement. 
Toujours créer une branche feature/[nom-tâche] depuis mvp2, 
pusher dessus, puis ouvrir une PR vers mvp2 via `gh pr create 
--base mvp2 --title "[nom-tâche]" --body ""` en fin de session.


