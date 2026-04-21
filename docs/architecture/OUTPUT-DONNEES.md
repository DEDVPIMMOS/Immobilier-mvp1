# Données extraites de l’enregistrement de visite

L’agent immobilier envoie **un enregistrement audio** après la visite. Le système doit en sortir **des données structurées** et **2 comptes-rendus**. Ce document décrit exactement ce qu’on extrait (l’output).

---

## 1) Ce qu’on a en entrée

- **Audio** : 30–40 min d’enregistrement de la visite (agent + acquéreur(s), parfois vendeur).
- **Meta optionnelles** (saisies à l’upload) : adresse du bien, type (visite / estimation / appel vendeur).

---

## 2) Données brutes qu’on garde (intermédiaires)

| Donnée | Description | Usage |
|--------|-------------|--------|
| **Transcription brute (raw)** | Texte mot à mot de Whisper, avec timecodes | Archive, debug, jamais écrasée |
| **Transcription nettoyée** | Même texte après ponctuation, suppression des “euh”, répétitions | Base pour générer les comptes-rendus |

---

## 3) Output 1 — Compte-rendu VENDEUR (à envoyer au vendeur)

**Objectif** : document prêt à envoyer au vendeur, ton professionnel, pas de jugement sur l’acquéreur.

| Bloc | Contenu attendu |
|------|------------------|
| **Résumé de la visite** | 2–4 paragraphes : déroulé, qui était présent, ambiance générale. |
| **Points positifs** | Ce qui a plu (quartier, luminosité, état, etc.). |
| **Points d’attention / objections** | Ce qui a été soulevé (prix, travaux, bruit…) sans jugement. |
| **Niveau d’intérêt** | Clair : très intéressé / intéressé avec questions / à voir / peu engagé. |
| **Prochaines étapes** | Relance prévue, visite complémentaire, offre, délai indiqué. |

**Règles** : pas de “le client n’a pas aimé”, pas de commentaire négatif sur l’acquéreur. Si une info n’est pas dans l’enregistrement → écrire “non mentionné”.

---

## 4) Output 2 — Compte-rendu INTERNE agence (suivi + actions)

**Objectif** : outil pour l’agent et l’agence : suivi, relances, actions.

| Bloc | Contenu attendu |
|------|------------------|
| **Résumé opérationnel** | En quelques lignes : quoi s’est dit, décisions ou attentes. |
| **Objections et freins** | Liste des freins exprimés (prix, financement, travaux, localisation, bruit, surface…). |
| **Statut acquéreur** | **Chaud** / **Tiède** / **Froid** (avec courte justification si possible). |
| **Actions à faire** | Ex. : “Relance J+3”, “Envoyer simulation financement”, “Rappeler après visite autre bien”. |
| **Tags** | Mots-clés pour filtrage : travaux, prix, financement, localisation, surface, calme, etc. |
| **Risques mentionnés** | Si quelque chose de bloquant a été dit (délai, autre bien, concurrence). |

**Règles** : si une info n’est pas dans l’enregistrement → “non mentionné”. Pas d’invention.

---

## 5) Données structurées (optionnel pour MVP, utile pour Logiciel 2)

Pour plus tard (suivi intelligent des acquéreurs), on peut stocker en plus un **JSON** avec des champs explicites :

```json
{
  "niveau_interet": "interesse",
  "statut_suivi": "chaud",
  "objections": ["prix", "travaux"],
  "points_positifs": ["quartier", "luminosite"],
  "prochaine_etape": "relance J+3",
  "tags": ["travaux", "prix", "financement"]
}
```

On pourra l’ajouter quand la génération des 2 comptes-rendus sera en place.

---

## 6) Récap : ce que l’agent voit à la fin

1. **Onglet Vendeur** : texte du compte-rendu vendeur (copier / éditer / export PDF).
2. **Onglet Interne** : texte du compte-rendu interne (copier / éditer / export PDF).

Les “données” qu’on extrait de l’enregistrement sont donc **ces deux textes structurés** (avec les blocs ci-dessus). Plus tard, on pourra ajouter le JSON structuré pour le suivi acquéreurs.
