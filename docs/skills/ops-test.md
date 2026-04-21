---
name: ops-test
description: Tester manuellement une feature. Utilise ce skill quand on te demande de vérifier que quelque chose marche, tester un endpoint, ou valider un déploiement.
---

# Test manuel ImmOS

## Test serveur
npm start → health 200 sur http://localhost:3000/api/health

## Test WhatsApp
1. Envoyer vocal sur le numéro WhatsApp Business
2. Vérifier : CR généré → boutons scoring → clic → score enregistré
3. Envoyer "Où en est [nom] ?" → vérifier résumé dossier

## Test dashboard
Ouvrir /mvp2 → vérifier 4 onglets : Actions, Acquéreurs, Biens, Diagnostic
Chaque onglet doit afficher des données (pas vide, pas crash)

## Test relance
/dossier-ab?acqId=X&bienId=Y → Générer relance → vérifier frein nommé + bouton WhatsApp

## Test import
/import → upload CSV → mapping → import → vérifier données dans dashboard

## Test CRON
Ouvrir dans navigateur : /api/cron/morning-briefing → { success: true/false }
Ouvrir : /api/cron/suivi-proactif → { success: true/false }
Ouvrir : /api/cron/calendar-check → { success: true/false }
