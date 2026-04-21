# Scoring — Calcul et dégradation des scores d'intention
Module utilitaire pur (pas de DB, pas d'endpoint). Échelle 0-10 avec dégradation temporelle.

## Fichiers
| Fichier | Rôle | Lignes |
|---------|------|--------|
| score.js | 3 fonctions : statut, priorité, score ajusté | 88 |
| index.js | Barrel export | 1 |

## Fonctions exportées
- deriveStatutFromScore(score) → chaud (≥7) / tiède (≥4) / froid (<4)
- calculatePriorite(score) → haute (≥7) / normale (≥4) / basse (<4)
- getAdjustedScore({score_brut, statut, derniere_activite}) → score dégradé

## Dégradation : 7j→-1 | 14j→-2 | 21j→-3
## Planchers : offre/compromis→7 | négociation→5 | chaud→3 | défaut→1
## Tables : aucune | Env vars : aucune | Dépendances : aucune

## Consommé par : crm/*, pipeline/post-job-actions, pipeline/db-upsert

## Changelog
- 69a52b4 refactor: restructuration modules — chaque dossier = un contexte isolé
## Roadmap post-pilot (ne pas builder avant premier contrat)

### Module 4 — Lead Intake "ImmOS Radar"
Intercepte les emails de leads portail (SeLoger/LeBonCoin/Bienici)
→ parsing Groq → email réponse 30s avec lien wa.me → pipeline WhatsApp
Spec complète : LEAD_INTAKE.md
Nouveau fichier à créer : src/modules/leads/intake.js
Nouvelle route : POST /leads/intake
Nouvelles env vars : POSTMARK_INBOUND_SECRET, LEADS_EMAIL_DOMAIN

### Module 5 — Matchmaker inter-agences
Pool acquéreurs anonymisés entre agences ImmOS
Score de matching 0-100% + network effect
Prérequis : 5+ agences clientes

### Module 6 — App Acquéreur
Interface mobile acquéreurs post-Matchmaker

## Concurrents surveillés

- VerbaFlo (UK) : $7M levés, WhatsApp immo, expansion EU — 12-18 mois avant France
- GoFlint (FR) : 4M€ + Microsoft, portail annonces, WhatsApp côté acquéreur
- Voir COMPETITOR.md pour analyse complète

## Features à intégrer (par priorité)

1. Qualification lead 60s sur WhatsApp (3 questions : usage / budget / délai)
2. Rapport mensuel automatique agent (métriques ROI ImmOS)
3. DPE dans dossier bien + relances frein DPE
4. Score lead visible à l'entrée (⭐⭐⭐ / ⭐⭐ / ⭐)

## Mécanismes de stickiness (ne pas compromettre)

1. Historique WhatsApp prisonnier — rapport acquéreur PDF auto-généré
2. Lead Intake crée dépendance opérationnelle — 30s vs 3h de délai
3. Matchmaker = network effect inter-agences
4. Data propriétaire = benchmark mensuel visible

## Nouveaux fichiers docs dans le repo

- LEAD_INTAKE.md — spec technique complète module 4
- ROADMAP_POST_PILOT.md — roadmap modules 4/5/6 + verticales
- COMPETITOR.md — analyse concurrentielle + features à voler
