---
name: ops-groq-prompt
description: Modifier un prompt LLM Groq en toute sécurité. Utilise ce skill quand on te demande de changer le CR généré, modifier le scoring IA, changer le format de sortie Groq, ajouter un champ au JSON, ou toucher à STRUCTURED_SYSTEM.
---

# Modifier un prompt Groq — Procédure sécurisée

## Avant de modifier
1. Lis le prompt actuel dans prompts.js (STRUCTURED_SYSTEM)
2. Note le nombre de tokens approximatif du prompt
3. Note MAX_TOKENS actuel (8000)

## Modification
1. Fais le changement dans le prompt
2. Si tu ajoutes un champ au JSON de sortie :
   - Ajoute le parsing dans parseStructuredResponse avec fallback null
   - Vérifie que tryRepairTruncated() ne casse pas avec le nouveau champ
3. Si tu augmentes significativement le prompt → augmente MAX_TOKENS proportionnellement

## Après modification
1. Vérifie que le JSON example dans le prompt est parseable
2. Vérifie : node -e "require('./src/modules/pipeline/prompts.js')" → pas d'erreur
3. Le filet de sécurité tryRepairTruncated gère les JSON tronqués

## Piège mortel
Ajouter un champ sans augmenter MAX_TOKENS → finish_reason=length → JSON tronqué → CR cassé
