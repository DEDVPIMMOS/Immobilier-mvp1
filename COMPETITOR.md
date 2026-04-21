# COMPETITOR.md — Veille concurrentielle ImmOS
*Mis à jour Avril 2026 — À réviser tous les 3 mois*

---

## Résumé exécutif

Personne ne fait exactement ce qu'ImmOS fait sur le marché français.
La fenêtre pour verrouiller le haut de gamme parisien est de 12-18 mois.
Le danger principal n'est pas un concurrent direct — c'est un acteur bien financé qui pivote.

---

## Carte des concurrents

### 🔴 DANGER IMMÉDIAT — VerbaFlo (UK/EU)

**Financement :** $7M seed (Pi Labs, mars 2026)
**ARR :** $1.3M en 8 mois
**Marché :** Student housing / PBSA / property management UK, expansion EU
**Canaux :** WhatsApp + email + SMS + voice + web chat
**Résultats clients :** 90% réponse plus rapide, 50% conversion en plus, 40-60% réduction des coûts
**Expansion :** Pays-Bas, Portugal, Pologne, Autriche, Allemagne — France non encore

**Pourquoi c'est dangereux :** vrai produit, vrai ARR, expansion EU agressive.
**Pourquoi pas encore une menace :** PBSA ≠ transaction immo. Ils ne connaissent pas SeLoger, RGPD FR, agences haut de gamme de transaction.
**Fenêtre :** 12-18 mois avant qu'ils arrivent sur notre terrain.

**Ce qu'on prend d'eux :**
- WorkFlo = nom de feature produit (ImmOS → "ImmOS Radar" pour Lead Intake)
- Rapport mensuel automatique avec métriques ROI → à builder impérativement
- Statistique clé : 60% des conversations hors heures de bureau → vendre le 24/7

---

### 🟡 PIVOT POTENTIEL — GoFlint (France)

**Financement :** 4M€ + BPI + Microsoft/OpenAI
**CA récurrent :** ~100k€ cible 2025 (faible pour 4M€ levés)
**Marché :** Portail d'annonces gratuit pour professionnels FR
**WhatsApp :** Flint-E = recherche de bien en langage naturel pour acquéreurs
**Modèle :** freemium 15€/mois boost — ne scale pas

**Pourquoi pas encore une menace :** portail ≠ outil agent. Leur WhatsApp est côté acquéreur. Leur modèle économique est cassé.
**Risque réel :** pivot vers outil agent avec WhatsApp. Ils ont Microsoft dans le dos.
**Ce qu'on prend d'eux :**
- DPE intégré dans le pipeline (passoires thermiques = frein majeur en haut de gamme)
- WhatsApp validé comme canal pour l'immo français

---

### 🟡 CONSULTANCY PAS PRODUIT — PropLinq (AU/UAE/US)

**Financement :** non divulgué
**Marché :** consultancy AI real estate, pas SaaS
**WhatsApp :** UAE/Moyen-Orient principalement
**Ce qu'on prend :** qualification lead en temps réel, objections gérées par IA, booking visite auto

---

### 🟢 ÉTABLI MAIS LIMITÉ — WHISE (Belgique/France)

**Type :** CRM complet (concurrent d'Apimo, pas d'ImmOS)
**Auto-réponse :** email/SMS en 5 minutes (ImmOS = 30 secondes)
**WhatsApp :** ❌
**IA :** ❌ personnalisation
**Ce qu'on prend :** leur promesse de réponse en 5 min est notre benchmark minimum

---

### 🟢 GÉNÉRIQUE — Ubiflow (France)

**Type :** agrégateur de leads portail vers CRM
**WhatsApp :** ❌
**IA :** ❌
**Ce qu'il fait :** centralise les leads, les route dans le CRM, tracking ROI portails
**Ce qu'on prend :** leur insight sur le tracking ROI portails par portail

---

### 🟢 SERVICE HUMAIN — Scorimmo (France)

**Type :** prestation humaine de qualification de leads
**Ce qu'il fait :** une équipe humaine appelle les leads à la place de l'agence
**Limite :** cher, pas scalable, pas 24/7
**Notre avantage :** même résultat, coût ×10 inférieur, instant

---

### 🌍 MOYEN-ORIENT — PropPilot.ai (Dubai)

**Marché :** UAE, pas France
**Feature set le plus avancé à étudier :**
- Qualification lead en 60 secondes sur WhatsApp (intent, budget, délai)
- Envoi floor plans / vidéos / location pins dans WhatsApp
- Follow-up automatique J+2, J+7, J+30
- Booking visite directement dans l'agenda agent
- Mystery Shopper audit : mesure le délai de réponse réel de l'agence

**À intégrer dans ImmOS :** la qualification en 60 secondes et le mystery shopper audit comme outil de prospection commerciale.

---

## Features à voler et intégrer

### PRIORITÉ 1 — Qualification lead en 60 secondes (PropPilot)

Premier message WhatsApp de l'acquéreur → ImmOS qualifie en 3 questions naturelles :

```
"Bonjour [Prénom] ! Pour vous préparer la meilleure réponse,
3 questions rapides :
1️⃣ Usage résidentiel ou investissement ?
2️⃣ Budget total (frais inclus) ?
3️⃣ Délai de projet ?"
```

Résultat → notification agent avec score : "⭐⭐⭐ Lead chaud — budget 1.2M€ — projet immédiat"

### PRIORITÉ 2 — Rapport mensuel automatique (VerbaFlo)

Envoyé par WhatsApp à l'agent le 1er du mois :

```
📊 Rapport ImmOS — [Mois]
Leads portail reçus : 47
Délai de réponse moyen : 28s
Clics WhatsApp : 19 (40%)
Visites générées : 8
Benchmark marché FR : 3h42
Votre avantage : ×475 plus rapide
```

Rend la valeur visible → empêche le churn → argument de vente.

### PRIORITÉ 3 — DPE dans le pipeline (GoFlint)

Ajouter champ DPE au dossier bien. Intégrer dans :
- Email de réponse Lead Intake : "Bien classé DPE E — éligible MaPrimeRénov'"
- Relances frein-first : si frein = DPE → relance avec data travaux / aides
- Score Matchmaker : DPE préféré de l'acquéreur vs DPE du bien

### PRIORITÉ 4 — Mystery Shopper commercial (PropPilot)

Outil de prospection : "On teste gratuitement le délai de réponse de votre agence."
ImmOS envoie une fausse demande de contact à l'agence cible → mesure le vrai délai → génère un rapport : "Votre agence répond en 4h23 en moyenne. ImmOS = 30 secondes."
Argument de vente béton, basé sur leur propre data.

---

## Les 4 mécanismes de stickiness — version peaufinée

### #1 — Historique WhatsApp prisonnier

Tout le contexte acquéreur est dans ImmOS. Quitter = perdre tout.

**Upgrades :**
- Rapport acquéreur PDF auto-généré après 3 interactions (envoyable au notaire)
- "ImmOS, où en est [nom] ?" → recherche dans historique complet
- Transfert de dossier entre agents si départ/vacances

### #2 — Lead Intake crée dépendance opérationnelle

Retour en arrière = 3h de délai de réponse. Personne ne fait ça volontairement.

**Upgrades :**
- Score visible à l'entrée (⭐⭐⭐ / ⭐⭐ / ⭐)
- Qualification 60 secondes avant de notifier l'agent
- Hors-bureau : message adapté qui humanise l'absence
- DPE dans l'email de réponse automatique

### #3 — Matchmaker crée network effect

Un agent seul a de la valeur. Dix agences ImmOS = réseau indestructible.

**Architecture :**
- Pool acquéreurs anonymisés entre agences du réseau
- Score de matching 0-100% avec raisons détaillées
- Notification auto à l'agent : "94% de match — proposer une visite ?"
- Commission prédéfinie dans contrat ImmOS → aucune friction
- Plus d'agences = plus de valeur pour chacune = impossible à abandonner sans perdre le réseau

### #4 — Data propriétaire = intelligence qui ne migre pas

**Upgrades :**
- Benchmark mensuel : performances agence vs marché FR
- Prédiction closing : après 3 mois de data, ImmOS prédit les 5 acquéreurs les plus susceptibles de faire offre dans 30 jours
- Taux de conversion par portail : "SeLoger vous apporte 60% de leads mais LeBonCoin 80% de visites"

---

## Tableau de veille concurrentielle

| Acteur | Argent | WhatsApp agent | Lead Intake FR | Haut de gamme | Threat level |
|--------|--------|---------------|----------------|---------------|-------------|
| VerbaFlo | $7M | Partiel | ❌ | ❌ | 🔴 Élevé (pivot possible) |
| GoFlint | 4M€ + MSFT | Acquéreur seul | ❌ | ❌ | 🟡 Moyen |
| WHISE | - | ❌ | Email 5min | ❌ | 🟢 Faible |
| PropPilot | - | ✅ UAE | ❌ FR | ❌ | 🟢 Pas FR |
| ImmOS | 0€ | ✅ complet | ✅ en build | ✅ focus | — |

---

## Fenêtre stratégique

**12-18 mois** avant que VerbaFlo arrive sur le marché FR de transaction.
**6 mois** pour signer 10 agences haut de gamme et activer le Matchmaker réseau.
**Objectif verrouillage :** réseau de 10 agences parisiennes haut de gamme = indestructible.

VerbaFlo fait du volume (200k unités). GoFlint fait du portail.
ImmOS fait du haut de gamme transaction — niche trop spécifique pour qu'ils priorisent.
Notre moat = connaissance du segment + réseau Matchmaker + data propriétaire agences.

---

## Prochaine mise à jour

- Vérifier si VerbaFlo annonce entrée France
- Surveiller GoFlint pour pivot outil agent
- Vérifier levées de fonds PropTech FR (RENT 2026 en novembre)
