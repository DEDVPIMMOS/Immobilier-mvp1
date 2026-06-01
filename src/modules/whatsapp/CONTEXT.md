# WhatsApp — Reception audio + webhook

## Role
Recoit les messages WhatsApp (audio, texte).
Detecte les messages audio -> declenche calls/pipeline.js.
Envoie les reponses formatees.

## Fichiers

| Fichier       | Role                                    |
|---------------|-----------------------------------------|
| client.js     | Client API Meta — envoi messages/boutons|
| webhook.js    | Reception + dedup message_id            |
| handler.js    | Routing par type de message             |
| scheduler.js  | Polling periodique (5 min)              |

## Flow audio entrant

1. Message audio recu sur webhook
2. Dedup par whatsapp_message_id
3. handler.js detecte type AUDIO
4. Appel calls/pipeline.js avec l'audio_url
5. Feedback retourne via client.js

## Regles critiques

- Dedup obligatoire : Meta renvoie parfois le meme message plusieurs fois
- UUID complet sur toutes les requetes DB
- Max 3 boutons par message WhatsApp
- Titre bouton max 20 caracteres
- Jamais de .like() sur UUID Supabase
