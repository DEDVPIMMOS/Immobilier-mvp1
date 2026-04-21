# ROADMAP_POST_PILOT.md — ImmOS
*Rédigé Avril 2026 — Ne pas builder avant le premier contrat signé*

---

## Priorité absolue maintenant

**Finir le pilote. Signer l'oncle. Premier euro encaissé.**

Rien dans ce document ne doit être buildé avant ça.

---

## Module 4 — Lead Intake (J+0 post-contrat)

Voir `LEAD_INTAKE.md` pour la spec complète.

**En une phrase :** ImmOS intercepte les emails de leads portail (SeLoger, LeBonCoin, Bienici), répond automatiquement en 30 secondes avec un email personnalisé + lien WhatsApp, et déclenche le pipeline CRM sans que l'agent touche à quoi que ce soit.

**Valeur :** transforme ImmOS d'outil back-office en produit qui touche directement le CA de l'agence. Justifie 300-500€/mois.

**Effort :** 4-6 jours Claude Code. Stack existante réutilisée à 80%.

---

## Module 5 — Matchmaker inter-agences (J+30 post-contrat)

**Le problème :** un acquéreur cherche un 4 pièces dans le 16ème, budget 1,5M€. L'agence A n'a pas le bien. L'agence B l'a mais ne connaît pas cet acquéreur. La transaction ne se fait pas, ou se fait en 3 mois de plus.

**Ce qu'ImmOS fait :** les agences ImmOS partagent leurs profils acquéreurs anonymisés dans un pool commun. Quand un nouveau bien rentre, ImmOS matche automatiquement avec les acquéreurs du réseau. Commission partagée définie à l'avance.

**Prérequis :** au moins 3-5 agences clientes pour que le réseau ait de la valeur.

**Source de données biens :** MoteurImmo (500k+ listings, candidat #1 post-pilot).

**Effort :** complexe — nécessite contrats inter-agences, confidentialité des données acquéreurs, UI de gestion des commissions partagées.

---

## Module 6 — App Acquéreur (J+90 post-contrat, après Matchmaker)

**Ce que c'est :** une interface mobile pour les acquéreurs suivis par les agences ImmOS.

**Fonctionnalités :**
- Voir ses visites programmées et les biens suivis
- Recevoir les CRs post-visite partagés par l'agent
- Envoyer ses retours post-visite directement
- Recevoir des alertes Matchmaker : "un bien correspondant à votre profil est disponible"
- Simulateur de capacité d'emprunt connecté aux données DVF du secteur

**Pourquoi ça renforce le produit :**
- L'acquéreur a une raison de rester dans l'écosystème ImmOS
- L'agent peut dire "vos acquéreurs ont accès à une app dédiée" — argument commercial
- Le Matchmaker devient beaucoup plus puissant avec une app côté acquéreur

**Pourquoi c'est après le Matchmaker :**
L'app acquéreur sans réseau d'agences = interface vide. Elle prend tout son sens quand le Matchmaker alimente des correspondances inter-agences.

**Complexité :**
- Produit B2C : cycle de vente différent, support différent, contraintes App Store
- RGPD : consentement explicite acquéreur, droits d'accès/suppression
- Tech : React Native ou PWA, notifications push, auth acquéreur séparée de l'auth agent

---

## Verticales post-immobilier

Recherche effectuée, classement par potentiel/effort :

### #1 — Qualiopi / Organismes de formation
**Problème :** les organismes de formation doivent produire des preuves documentaires massives pour l'audit Qualiopi (compte rendu de chaque session, évaluation stagiaires, traçabilité). Processus 100% manuel, chronophage, source d'échec aux audits.

**ImmOS adapté :** CR vocal post-session → structuration automatique → dossier conformité Qualiopi. Pipeline identique, contexte métier différent.

**Marché :** 75 000 organismes de formation en France, dont ~15 000 certifiés Qualiopi.

### #2 — Cabinets d'avocats
**Problème :** CR de réunion client, suivi dossiers, relances procédures. Contact de l'ami d'Arthur potentiel premier client.

**ImmOS adapté :** pipeline CR vocal → structuration dossier client → relances automatiques. WhatsApp moins adapté (confidentialité), potentiellement email-first.

### #3 — Médical (médecins, sages-femmes)
**Problème :** CR de consultation, suivi patient, relances rendez-vous. Contact sage-femme famille potentiel.

**Complexité :** HDS (Hébergement Données de Santé) obligatoire — infrastructure séparée, certifiée. Coût d'entrée élevé.

---

## Seuils financiers

| Étape | MRR cible | Clients nécessaires |
|-------|-----------|---------------------|
| Survie Paris (2 fondateurs) | 3 000€ net | ~8-10 agences à 400€ |
| Confort | 6 000€ net | ~18-20 agences |
| Scale (1ère embauche) | 15 000€ | ~40 agences |

Pricing envisagé post-Lead Intake :
- Offre Core (CR + CRM + relances) : 200€/mois
- Offre Pro (Core + Lead Intake) : 400€/mois
- Offre Network (Pro + Matchmaker) : 600€/mois + % commission inter-agences

---

## Principes de roadmap

1. **Finir le pilot avant tout** — aucune feature nouvelle jusqu'au premier contrat
2. **Un module à la fois** — Lead Intake → Matchmaker → App Acquéreur, dans cet ordre
3. **Les verticales après 10 clients immo** — pas avant d'avoir un produit stable et des revenus
4. **Pilot before expansion** — chaque nouveau module validé sur l'oncle avant déploiement
