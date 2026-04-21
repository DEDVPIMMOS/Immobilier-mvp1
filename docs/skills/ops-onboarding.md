---
name: ops-onboarding
description: Onboarding d'une nouvelle agence. Utilise ce skill quand on parle d'ajouter un client, configurer une agence, préparer le premier lancement, ou migration de données.
---

# Onboarding nouvelle agence ImmOS

## Checklist avant lancement
1. Créer l'agent dans Supabase (POST /api/admin/create-agent)
2. Configurer WHATSAPP_AGENT_PHONE avec le numéro de l'agent
3. Partager le Google Calendar avec le service account
4. Configurer GOOGLE_CALENDAR_ID avec l'email du calendrier
5. L'agent exporte ses données depuis son CRM actuel (CSV)
6. Upload sur /import → mapping → import → enrichissement IA
7. Tester le vocal WhatsApp → CR → scoring
8. Vérifier le briefing matin (lendemain 8h30)
9. Former l'agent : "Nouvelle visite" → vocal → boutons

## Temps estimé : 30 minutes (hors import si gros volume)

## Pour le pilote
- CRM actuel : ImmoFacile (AC3)
- Export : CSV (biens + contacts + visites)
- Import via /import
- Pas de suppression de l'ancien CRM — les deux coexistent
