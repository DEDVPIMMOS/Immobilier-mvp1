# SKILL — Matchmaker interne

Module déterministe (zéro LLM) qui identifie les acquéreurs correspondant à un bien et alerte l'agent via WhatsApp.

## Fichiers

| Fichier | Rôle | Lignes |
|---------|------|--------|
| scorer.js | Algo pur — fonctions sans I/O, testables isolément | 122 |
| matcher.js | Orchestrateur — charge acquéreurs Supabase, score, filtre en buckets fort/moyen | 94 |
| notifier.js | Formatage message + envoi WhatsApp (notifyMatchs, sendFicheAcquereur) | 108 |

## Routes exposées

Aucune route HTTP propre. Appelé par :
- `POST /api/mvp2/bien` (crm/biens.js) → `findMatchesForBien` async → `notifyMatchs` si fort ≥70
- `/match [adresse]` (whatsapp/commands.js) → `findMatchesForBienByAdresse`
- `/notifier [nom]` (whatsapp/commands.js) → `sendFicheAcquereur`
- Briefing matin (cron/morning-briefing.js) → `findMoyenMatchesForRecentBiens(24)` pour section 50-69

## Scoring (100 pts max)

| Critère | Points | Règle |
|---------|--------|-------|
| Budget | 40 (+10 bonus) | 40 si ≤ prix_max, +10 si ≤ prix_ideal. > prix_max = éliminatoire |
| Pièces | 25 / 15 / 5 | Écart 0 / 1 / 2 pièces |
| Intention | 20 / 12 / 5 | intention_score ≥8 / 5-7 / <5 |
| Dealbreakers | éliminatoire | substring lowercase sur adresse + description |
| Bonus CHAUD | +10 | Si offre existante OU intention_score ≥8 |
| Bonus Relance | +5 | Si date_prochaine_relance ≤ J+7 |

Seuils : **≥70** = alerte immédiate · **50-69** = briefing matin

## Tables Supabase

| Table | Accès | Usage |
|-------|-------|-------|
| acquereurs | SELECT | Tous acquéreurs actifs (filtre statuts exclus : perdu/compromis/achete/archive) |
| timeline_events | SELECT | Détection CHAUD (type='offre') |
| biens | SELECT | Chargement bien par ID ou adresse (ilike) |

## Dépendances inter-modules

- **whatsapp/client.js** : `sendTextMessage` pour les alertes
- **whatsapp/commands.js** : commandes `/match` et `/notifier` appellent matcher/notifier
- **crm/biens.js** : POST nouveau bien déclenche le matching
- **cron/morning-briefing.js** : section matchs moyens dans le briefing

## Edge cases connus

- `prix_max` null → acquéreur exclu du matching (pas de budget = pas de score)
- `nb_pieces` null (acquéreur OU bien) → score pièces = 0, pas éliminatoire
- Dealbreakers vides → pas d'élimination, score normal
- CHAUD dérivé sans colonne DB : croisement `timeline_events.type='offre'` + `intention_score ≥8`
- Limit 500 acquéreurs par agent — peut poser problème si portefeuille très large
- `WHATSAPP_AGENT_PHONE` manquant → notif silencieusement ignorée (sent: false)
- Biens sans adresse ni description → dealbreakers jamais éliminatoires (hay = '')
