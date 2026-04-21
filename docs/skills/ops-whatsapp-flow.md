---
name: ops-whatsapp-flow
description: Modifier ou ajouter un flux WhatsApp. Utilise ce skill dès qu'on te demande de changer le comportement de l'agent WhatsApp, ajouter des boutons, modifier les réponses, ajouter un flow conversationnel, ou toucher à whatsapp-flows.js.
---

# Flow WhatsApp ImmOS

## Architecture des boutons WhatsApp
- Quick Reply : max 3 boutons, titre max 20 chars, ID max 256 chars
- ID format : [action]_[data] (ex: score_9_[uuid], suivi_repondu_[uuid])
- UUID complet dans l'ID (jamais de .slice())
- Callback handler : .eq('id', fullUuid).maybeSingle() (jamais .like())

## Pattern d'ajout d'un nouveau flow
1. Définir les boutons dans la fonction d'envoi (dans flows.js)
2. Ajouter le handler de callback dans handleButtonResponse (flows.js)
3. Format callback : if (buttonId.startsWith('prefix_')) { ... }
4. Toujours try/catch le handler
5. Répondre à l'agent avec un message de confirmation

## Envoi de messages
- sendTextMessage(phoneNumberId, to, text) — texte simple
- sendQuickReplyButtons(phoneNumberId, to, bodyText, buttons) — avec boutons

## Règles
- phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID
- Le numéro de l'agent = process.env.WHATSAPP_AGENT_PHONE
- Les messages WhatsApp ont un max de 4096 chars
- Anti-doublon : vérifier avant d'envoyer (Map avec TTL)
- Logs : console.log('[WhatsApp] action: description')

## Fichiers du module
| Fichier | Rôle | Quand le toucher |
|---------|------|-----------------|
| flows.js | Flux CR + scoring + boutons | Nouveau flow conversationnel |
| persist.js | Sauvegarde en base | Changer ce qui est persisté |
| query.js | Interrogation "où en est X ?" | Changer les réponses aux questions |
| scheduler.js | Relances programmées | Timing des relances |
| routes.js | Webhook entrant | Jamais sauf nouveau type de message |
