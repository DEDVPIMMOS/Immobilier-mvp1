# Matchmaker — Scoring bien × acquéreur

Module déterministe (zéro LLM) qui identifie les acquéreurs correspondant à un bien.
Alerte WhatsApp ≥70, briefing matin 50-69.

## Fichiers
| Fichier | Rôle | Lignes |
|---------|------|--------|
| scorer.js | Algo pur (fonctions sans I/O, testables) | 122 |
| matcher.js | Orchestrateur : charge acquéreurs Supabase, score, filtre buckets | 94 |
| notifier.js | Format + envoi WhatsApp (notifyMatchs, sendFicheAcquereur) | 108 |

## Scoring (100 pts max)
- Budget 40 (+10 si ≤ prix_ideal ; > prix_max = éliminatoire)
- Pièces 25 / 15 / 5 (écart 0 / 1 / 2)
- Intention 20 / 12 / 5 (intention_score ≥8 / 5-7 / <5)
- Dealbreakers : substring lowercase sur adresse + description = éliminatoire
- Bonus : CHAUD (+10) · relance ≤ J+7 (+5)

## CHAUD
Dérivé sans colonne DB dédiée : `timeline_events.type='offre'` OR `intention_score ≥ 8`.

## Branchements
- `POST /api/mvp2/bien` (crm/biens.js) → `findMatchesForBien` async, `notifyMatchs` si fort
- `/match [adresse]` (whatsapp/commands.js) → `findMatchesForBienByAdresse`
- `/notifier [nom]` (whatsapp/commands.js) → `sendFicheAcquereur`
- Briefing matin (cron/morning-briefing.js) → `findMoyenMatchesForRecentBiens(24)` pour section 50-69

## Tables lues
`acquereurs` (filtre statut perdu/compromis/achete/archive), `timeline_events` (CHAUD), `biens`.

## Env vars
`WHATSAPP_AGENT_PHONE` pour la notif POST /bien et briefing matin.
