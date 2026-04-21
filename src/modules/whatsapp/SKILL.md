# Skill — Travailler dans le module WhatsApp

## Ajouter un flow conversationnel
1. Définir les boutons dans flows.js → sendQuickReplyButtons()
   - Max 3 boutons, titre max 20 chars, ID max 256 chars
   - ID format : [action]_[UUID-COMPLET] — JAMAIS de .slice()
2. Ajouter handler dans handleButtonReply (flows.js)
   - Pattern : if (buttonId.startsWith('monprefix_')) { ... }
   - Si handler > 30 lignes → extraire dans un fichier séparé (comme cr-vendeur-handlers.js)
3. try/catch obligatoire, .eq() + .maybeSingle() — JAMAIS .like()

## Ajouter une commande vocale/texte
1. Ajouter pattern dans commands.js (array COMMANDS)
2. Créer handler async function handleMonAction(from, text)
3. Extraction : regex d'abord, extractParams(text, fields) Groq 8b si insuffisant
4. Ajouter dans HANDLERS map en bas de commands.js
5. Commande détectée AVANT le flow CR et les queries dossier

## Envoyer un message
- sendTextMessage(to, text) — max 4096 chars
- sendQuickReplyButtons(to, body, buttons) — max 3 boutons
- Anti-doublon message_id : Map TTL 1h dans routes.js

## Quel fichier modifier
| Je veux... | Fichier |
|------------|---------|
| Nouveau flow boutons | flows.js (ou fichier séparé si > 30 lignes) |
| Nouvelle commande texte/vocale | commands.js |
| Modifier la persistance | persist.js |
| Modifier les queries dossier | query.js |
| Modifier les relances auto | scheduler.js |
| Boutons CR vendeur hebdo | cr-vendeur-handlers.js |

## Piège connu
Le vocal direct (sans "Nouvelle visite") → hasContext=false
→ les identifiants sont dans result.identifiants_visite (pas profil_social)
