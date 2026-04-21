# Relances Intelligentes — Documentation Technique

## 🎯 Problème résolu (TICKET 1)

**Avant** : La relance ignorait le statut et le contexte de la visite. Exemple : acquéreur chaud avec contre-visite prévue → la relance proposait d'autres biens.

**Après** : La relance est ultra-personnalisée selon le statut réel de l'acquéreur et le contexte de la visite.

---

## 🔧 Architecture

### 1. **Assignation du statut par le LLM**

Le LLM (llama-3.3-70b) assigne désormais directement le statut (`chaud` / `tiède` / `froid`) lors de la génération des comptes-rendus.

**Nouveau champ dans `structured_output` :**
```json
{
  "statut_acquereur": "chaud|tiède|froid",
  "contre_visite_prevue": true|false,
  "dictee_bullets": ["point 1", "point 2", "..."]
}
```

**Règles LLM :**
- **Chaud** = enthousiaste, prêt à avancer, questions de finalisation
- **Tiède** = intéressé mais hésitant, objections à traiter
- **Froid** = peu convaincu, nombreuses réserves ou pas engagé

Si le LLM ne renvoie pas le champ, le système dérive automatiquement le statut depuis `intention_score` :
- Score ≥ 8 → chaud
- Score 5-7 → tiède
- Score < 5 → froid

---

### 2. **Endpoint de génération**

**Route :** `POST /api/mvp2/generer-relance`

**Body :**
```json
{
  "acquereur_id": "uuid"
}
```

**Réponse :**
```json
{
  "success": true,
  "relance": "Bonjour Thomas,\n\nSuite à votre visite de samedi...",
  "statut": "chaud",
  "acquereur": { "id": "...", "nom": "..." }
}
```

**Processus :**
1. Charge l'acquéreur + dernier job DONE
2. Extrait le contexte depuis `structured_output` :
   - `statut_acquereur`
   - `dictee_bullets`
   - `verbatim_decisif`
   - `points_forts`
   - `objections`
   - `timing` (J+1, J+2…)
   - `contre_visite_prevue`
3. Appelle Groq avec prompt contextuel
4. Retourne la relance personnalisée

---

### 3. **Règles contextuelles injectées au LLM**

Le prompt varie selon le statut détecté :

#### **Chaud + contre-visite prévue**
```
→ Confirmer le RDV, rassurer sur les points forts, anticiper les dernières questions.
Ton : enthousiaste mais professionnel, ne pas sur-vendre.
```

#### **Chaud sans timing**
```
→ Proposer une contre-visite rapidement (sous 3-5 jours), créer l'urgence sans pression.
Ton : proactif et confiant.
```

#### **Tiède**
```
→ Répondre spécifiquement aux objections détectées, apporter des éléments de réassurance concrets.
→ Proposer une visite complémentaire ou un échange téléphonique pour lever les doutes.
Ton : empathique et rassurant.
```

#### **Froid**
```
→ Proposer des biens alternatifs qui répondent mieux à ses critères.
→ Rester en contact sans insister, laisser une porte ouverte.
Ton : courtois et non-intrusif.
```

---

## 📊 Contexte transmis au LLM

```
CONTEXTE DE LA VISITE :
Statut acquéreur : CHAUD
Nom : Thomas Bernard
Bien : 12 rue de Rivoli, 75001 Paris

Notes de visite (dictée agent) :
- Très emballé par la luminosité du salon
- Question sur les charges de copropriété
- Parle d'une contre-visite avec ses parents ce weekend

Verbatim décisif de l'acquéreur : "C'est exactement ce qu'on cherche niveau emplacement"
Points forts appréciés : luminosité salon, calme rue, proximité école
Objections détectées : montant charges
Timing : J+2
Contre-visite prévue : OUI

RÈGLE : Acquéreur CHAUD avec contre-visite prévue ou timing court.
→ Confirmer le RDV, rassurer sur les points forts, anticiper les dernières questions.
Ton : enthousiaste mais professionnel, ne pas sur-vendre.
```

---

## 🧪 Tests

**24 tests unitaires** valident le comportement :

```bash
npm test
```

**Résultats attendus :**
- ✓ Dérivation statut depuis score (4 tests)
- ✓ Contexte transmis au LLM (4 tests)
- ✓ Règles contextuelles appliquées (4 tests)

---

## 🚀 Utilisation

### Depuis l'interface (à implémenter)

Dans `dossier-ab.html`, ajouter un bouton "Générer relance" qui appelle l'endpoint :

```javascript
async function genererRelance(acquereurId) {
  const res = await fetch('/api/mvp2/generer-relance', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + getToken()
    },
    body: JSON.stringify({ acquereur_id: acquereurId })
  });
  const data = await res.json();
  if (data.success) {
    alert('Relance générée :\n\n' + data.relance);
  }
}
```

### Depuis l'API

```bash
curl -X POST https://immos.railway.app/api/mvp2/generer-relance \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"acquereur_id": "uuid-acquéreur"}'
```

---

## ⚙️ Fonction helper

**`deriveStatutFromScore(score)`**
```javascript
function deriveStatutFromScore(score) {
  if (score == null || score === undefined) return 'tiède';
  if (score >= 8) return 'chaud';
  if (score >= 5) return 'tiède';
  return 'froid';
}
```

**`generateRelanceText(context)`**
- Construit le prompt contextuel
- Appelle Groq llama-3.3-70b
- Température 0.4 (créatif mais cohérent)
- Max 800 tokens (4-6 lignes email pro)

---

## 🔐 Sécurité

- Endpoint protégé par `requireAuth` + `mustHaveAgent`
- Seul l'agent propriétaire de l'acquéreur peut générer la relance
- Pas de fuite de données sensibles (filtré par `agent_id`)

---

## 📝 Format relance

**Exemple sortie pour acquéreur chaud + contre-visite prévue :**

```
Bonjour Thomas,

Suite à votre visite de samedi au 12 rue de Rivoli, je voulais confirmer notre rendez-vous de ce weekend avec vos parents. Vous aviez mentionné que "c'est exactement ce qu'on cherche niveau emplacement" — c'est un excellent indicateur ! 

Concernant les charges de copropriété que vous aviez évoquées (185€/mois), je vous envoie le détail complet avec historique des 3 dernières années pour que vous puissiez l'étudier avant la contre-visite.

Je reste disponible d'ici là si vous avez la moindre question.

Bien cordialement,
Votre agent
```

---

## 📌 Intégration avec le reste du système

- Les champs `statut_acquereur`, `contre_visite_prevue`, `dictee_bullets` sont désormais stockés dans `jobs.structured_output`
- Ils sont disponibles pour tous les modules (dashboard, analytics, matchmaking…)
- Le statut dérivé peut être utilisé pour prioriser les actions dans le CRM

---

## 🛠️ Prochaines étapes (si besoin)

1. Ajouter un bouton "Générer relance" dans `dossier-ab.html`
2. Historiser les relances envoyées (table `relances_historique`)
3. A/B testing : comparer taux de réponse relances intelligentes vs. relances génériques
4. Webhook Zapier pour envoyer automatiquement la relance par email/SMS

---

**Date de livraison :** 24 mars 2026  
**Commit :** `feat: relances intelligentes contextuelles (TICKET 1)`  
**Tests :** 24/24 ✓  
**Déployé :** Railway (auto-deploy sur push main)
