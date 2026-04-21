---
name: ops-multitenancy
description: Multi-tenancy et isolation des données. Utilise ce skill quand on parle de plusieurs agences, isolation des données, agent_id, agency_id, ou sécurité des données entre clients.
---

# Multi-tenancy ImmOS

## État actuel
AUTH_DISABLED=true → agent_id = null partout → toutes les données partagées.
OK pour le pilote mono-agence. CRITIQUE à fixer avant le 2ème client.

## Ce qu'il faut faire (post-pilote)
1. AUTH_DISABLED=false en production
2. Chaque endpoint filtre par agent_id : .eq('agent_id', req.agentId)
3. Vérifier que agent_id est NOT NULL sur chaque INSERT
4. Les données WhatsApp sont liées au numéro de téléphone → un numéro = un agent

## Gaps identifiés (audit 2026-04-06)
- dossiers-ab.js : fetch acquéreur/bien/timeline/actions sans filtre agent_id
- acquereurs.js : filtre conditionnel (if req.agentId) → pas de filtre si null
- timeline endpoints : aucun filtre agent_id

## Tables avec agent_id
jobs, acquereurs, biens, dossiers_ab, actions_suivi, timeline_events

## Piège
Si un endpoint oublie le filtre agent_id → un agent voit les données d'un autre
