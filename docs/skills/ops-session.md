---
name: ops-session
description: Gestion des sessions WhatsApp. Utilise ce skill quand on te demande de modifier l'état conversationnel, le flow de questions, la persistence des sessions, ou le comportement après redémarrage.
---

# Sessions WhatsApp ImmOS

## Où est le state
flows.js:13 — `const sessions = {}` — objet en mémoire (non persisté).
Perdu à chaque redéploiement Railway.

## Cycle de vie
1. Agent envoie "Nouvelle visite" → session créée (state: attente_adresse)
2. Agent répond l'adresse → state: attente_nom_acquereur
3. Agent répond le nom → state: attente_nom_proprietaire
4. Agent répond le proprio → state: attente_vocal
5. Agent envoie vocal → CR généré → session nettoyée (state: idle)

## Vocal direct (sans "Nouvelle visite")
- Pas de session → state: idle
- Les identifiants sont extraits du structured_output (identifiants_visite)

## Après redémarrage serveur
Sessions perdues. L'agent doit renvoyer "Nouvelle visite" + vocal.
Acceptable pour le MVP mono-agent. À persister en Supabase pour multi-tenant.

## Anti-patterns
- Ne jamais stocker de données sensibles dans la session
- Toujours nettoyer la session après le CR (pas de session zombie)
- Ne jamais .slice() un UUID dans les boutons
