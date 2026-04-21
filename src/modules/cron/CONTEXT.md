# Cron — Tâches planifiées (briefing, suivi, calendar, CR vendeur, notifications)
Jobs déclenchés par cron-job.org : briefing, suivi proactif, Calendar, CR vendeur hebdo, notifications contextuelles.

## Fichiers
| Fichier | Rôle | Lignes |
|---------|------|--------|
| notifications.js | Notifications contextuelles (5 types, /2h) | 185 |
| cr-vendeur-hebdo.js | CR vendeur automatique hebdomadaire | 172 |
| suivi-proactif.js | Alertes proactives dossiers inactifs | 182 |
| morning-briefing.js | Briefing matin WhatsApp 8h30 + alertes | 183 |
| calendar-trigger.js | Détection visites Google Calendar | 155 |
| health.js | Health check + routes cron | 143 |
| cron-health.js | Monitoring état des crons | 24 |
| index.js | Exports module | 8 |

## Endpoints
| Méthode | Route | Fréquence |
|---------|-------|-----------|
| GET | /api/cron/morning-briefing | 8h30 Paris |
| GET | /api/cron/suivi-proactif | 9h00 Paris |
| GET | /api/cron/calendar-check | /15 min |
| GET | /api/cron/cr-vendeur-hebdo | dim 18h Paris |
| GET | /api/cron/notifications | /2h |
| GET | /health, /api/health, /api/health/crons | — |

## Notifications (5 types)
score_baisse, deadline_nego, inactivite, proprio_silencieux
Anti-doublon 48h par type+dossier. Max 5/exécution. Priorité : deadline > score > inactivité > proprio.

## Boutons WhatsApp
- notif_relance_[id], notif_ignore_[id], notif_reporter_[id], notif_appel_[id], notif_rapport_[id]
- crvendeur_send_[bienId], crvendeur_edit_[bienId], crvendeur_skip_[bienId]

## Changelog
- Notifications contextuelles ajoutées (notifications.js + notif-handlers.js)
- Briefing matin intègre les alertes actives
- CR vendeur hebdo (cr-vendeur-hebdo.js)
