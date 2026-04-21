# LEAD_INTAKE.md — Module 4 ImmOS
*Rédigé post-recherche — Avril 2026*

---

## Problème résolu

Quand un acquéreur clique "contacter l'agence" sur SeLoger, LeBonCoin ou Bienici, le portail envoie un email de notification à l'agence. L'agent voit cet email… quand il le voit. Le standard de qualité des meilleurs réseaux français (RE/MAX) est de répondre dans les **3 heures**. Un délai de réponse sous la minute génère +390% de taux de conversion. Les leads portail sont périssables : -50% de clics sur une annonce en 72h (données SeLoger).

ImmOS répond en **30 secondes** sans que l'agent touche à quoi que ce soit.

---

## Pipeline complet

```
Acquéreur clique "contacter" sur SeLoger/LeBonCoin/Bienici
        ↓
Email de notification envoyé à leads-agence@leads.immos.tech
        ↓ (< 2 secondes)
Postmark reçoit l'email → webhook JSON → Railway /leads/intake
        ↓ (< 5 secondes)
Groq 70b parse l'email → extrait : prénom, nom, téléphone, email,
message, référence bien, portail source
        ↓
Création dossier acquéreur dans Supabase (dossiers_ab)
+ création du bien si référence inconnue
        ↓ (< 30 secondes total)
ImmOS envoie un EMAIL de réponse automatique à l'acquéreur
(via Resend — déjà en variable d'env)
        ↓
L'acquéreur clique sur le lien WhatsApp dans l'email → opt-in naturel
        ↓
ImmOS reçoit le premier message WhatsApp entrant du lead
→ pipeline WhatsApp existant prend le relais
→ notification agent avec résumé complet
```

---

## Architecture RGPD

### Pourquoi on ne peut pas WhatsApp directement

Selon la CNIL et francenum.gouv.fr (mars 2026) :
> BtoC Prospect + Messageries instantanées (WhatsApp, Messenger) → **OPT-IN obligatoire, consentement requis.**

Un acquéreur qui contacte l'agence via SeLoger n'a pas consenti à être contacté sur WhatsApp. Contact direct = hors-cadre RGPD.

### La solution : email first + wa.me link

L'email de réponse est une **réponse directe à une sollicitation entrante** → base légale = intérêt légitime. Pas de prospection, pas de consentement requis.

Le lien `wa.me` dans l'email donne le choix à l'acquéreur d'ouvrir WhatsApp. S'il clique → il initie le contact → **opt-in naturel et valide**.

```
https://wa.me/33XXXXXXXXX?text=Bonjour%2C+je+vous+contacte+au+sujet+du+bien+réf.+XXXXX
```

Quand le lead envoie ce premier message :
- ImmOS reçoit via le webhook WhatsApp Business API existant
- Cross-reference numéro de téléphone → dossier créé depuis l'email portail
- Pipeline WhatsApp démarre : accueil personnalisé, qualification, notification agent

---

## Template email de réponse automatique

**Objet :** `Votre demande pour [Titre du bien] — Réf. [XXXXX]`

```
Bonjour [Prénom],

Merci pour votre intérêt pour [Titre du bien] situé [adresse courte],
proposé à [prix].

[Prénom Agent], votre conseiller chez [Nom Agence], a bien reçu votre
demande et vous recontacte très prochainement.

En attendant, si vous souhaitez échanger directement ou poser une
question sur ce bien :

→ [Discuter avec [Prénom Agent] sur WhatsApp]
   (lien wa.me pré-rempli avec réf. du bien)

À très vite,
[Prénom Agent]
[Nom Agence] — [Téléphone agence]

---
Vous recevez cet email car vous avez contacté notre agence via [Portail].
```

Variables injectées par Groq depuis les données extraites + données agence en DB.

---

## Implémentation technique

### Option d'interception choisie : Postmark Inbound (Option B)

**Pourquoi Postmark et pas le forwarding manuel :**
- ImmOS contrôle toute la chaîne — pas de dépendance à la boîte email de l'agence
- Aucune règle de forwarding qui peut casser silencieusement
- Postmark parse l'email HTML → JSON structuré immédiatement
- Scalable à n agences sans friction
- Pricing : gratuit jusqu'à 100 emails/mois, puis $15/mois (100k emails)

**Configuration côté agence :**
L'agence va dans ses paramètres SeLoger Pro / LeBonCoin Pro / Bienici Pro et change l'adresse email de réception des leads de `contact@agence.com` vers `agence-slug@leads.immos.tech`. 2 minutes, une fois.

**Configuration côté ImmOS :**
- Domaine `leads.immos.tech` créé sur Ionos (déjà propriétaire de `immos.tech`)
- MX records du sous-domaine pointent vers Postmark
- Postmark → webhook POST vers `https://[railway-url]/leads/intake`

### Nouveau fichier : `src/modules/leads/intake.js`

```javascript
// Responsabilités :
// 1. Recevoir le webhook JSON de Postmark
// 2. Vérifier signature Postmark (sécurité)
// 3. Détecter le portail source (SeLoger / LeBonCoin / Bienici / autre)
// 4. Passer le body HTML/Text à Groq pour extraction structurée
// 5. Créer/updater le dossier acquéreur dans dossiers_ab
// 6. Envoyer l'email de réponse via Resend
// 7. Logger l'événement

// Prompt Groq d'extraction :
// "Tu reçois un email de notification d'un portail immobilier français.
//  Extrais en JSON : prenom, nom, telephone, email, message,
//  reference_bien, titre_bien, prix_bien, portail_source.
//  Si une donnée est absente, retourne null. Retourne uniquement le JSON."

// Règles code ImmOS :
// - Pas de .single() Supabase
// - Pas de classes JS
// - module.exports functions uniquement
// - Fichier < 400 lignes
```

### Gestion des formats par portail

Les emails de notification varient par portail mais Groq (llama-3.3-70b) s'adapte sans regex. Formats confirmés :
- **SeLoger** : email from `noreply@seloger.com`, HTML structuré, contient ref bien
- **LeBonCoin** : email from `@leboncoin.fr`, format plus simple
- **Bienici** : email from `@bienici.com`, format similaire SeLoger
- **Site agence** : variable — Groq gère

### Déduplication

Si même numéro de téléphone reçu depuis 2 portails → détection par `telephone` dans `dossiers_ab` → pas de doublon, update du dossier existant avec nouvelle source.

### Nouvelle variable d'environnement à ajouter

```
POSTMARK_INBOUND_SECRET=   # Pour vérifier les webhooks Postmark
LEADS_EMAIL_DOMAIN=leads.immos.tech
```

### Nouvelle route Express

```
POST /leads/intake    → src/modules/leads/intake.js
```

---

## Migration SQL à préparer

```sql
-- Ajouter à dossiers_ab :
ALTER TABLE dossiers_ab
ADD COLUMN IF NOT EXISTS portail_source TEXT,        -- 'seloger' | 'leboncoin' | 'bienici' | 'site'
ADD COLUMN IF NOT EXISTS lead_email TEXT,            -- email de l'acquéreur
ADD COLUMN IF NOT EXISTS lead_message_initial TEXT,  -- message original du lead
ADD COLUMN IF NOT EXISTS lead_intake_at TIMESTAMPTZ, -- timestamp réception email portail
ADD COLUMN IF NOT EXISTS email_reponse_sent BOOLEAN DEFAULT FALSE,
ADD COLUMN IF NOT EXISTS whatsapp_optin BOOLEAN DEFAULT FALSE; -- true quand le lead envoie le 1er WA
```

---

## Nouvelles tables à créer

```sql
-- Suivi des leads entrants (analytics)
CREATE TABLE IF NOT EXISTS lead_intake_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dossier_id UUID REFERENCES dossiers_ab(id),
  portail_source TEXT,
  received_at TIMESTAMPTZ DEFAULT NOW(),
  email_sent_at TIMESTAMPTZ,
  whatsapp_optin_at TIMESTAMPTZ,
  agent_notified_at TIMESTAMPTZ,
  email_raw TEXT  -- stocker l'email original pour debug
);
```

---

## Argument commercial

**Prix justifié : 300-500€/mois**

| Scénario | Valeur |
|----------|--------|
| Transaction haut de gamme Paris | 15 000 - 40 000€ de commission |
| Leads portail / mois (agence moyenne) | 30 à 80 |
| Conversion actuelle (réponse 3h+) | ~5-10% |
| Conversion estimée (réponse 30s) | 2 à 4x supérieure |
| Leads supplémentaires convertis / mois | +2 à +4 |
| CA supplémentaire / mois | 30 000 - 160 000€ |
| Abonnement ImmOS | 300-500€ |

**Phrase commerciale :**
*"ImmOS répond à vos leads portail en 30 secondes pendant que vous êtes en visite. Vous ne perdez plus jamais un acquéreur parce que vous n'avez pas vu l'email."*

---

## Ce qui est déjà construit et réutilisé

- ✅ WhatsApp Business API webhook entrant → `src/modules/whatsapp/`
- ✅ Création dossier acquéreur Supabase → `src/modules/crm/`
- ✅ Envoi WhatsApp personnalisé → `src/modules/whatsapp/`
- ✅ Notification agent WhatsApp → messages existants
- ✅ Variable RESEND_API_KEY + EMAIL_FROM → déjà en env
- ✅ Groq 70b prompt extraction → pattern déjà utilisé dans pipeline

**Ce qu'il faut builder :**
1. `src/modules/leads/intake.js` — endpoint Postmark + parser Groq (2 jours)
2. Template email Resend avec wa.me link (1 jour)
3. Configuration DNS `leads.immos.tech` + Postmark (1 jour)
4. Migration SQL (quelques heures)
5. Tests multi-portails (1 jour)

**Total estimé : 4-6 jours de Claude Code**

---

## Statut

- [ ] DNS `leads.immos.tech` configuré sur Ionos
- [ ] Compte Postmark créé + MX configurés
- [ ] Migration SQL exécutée
- [ ] `src/modules/leads/intake.js` buildé
- [ ] Template email Resend validé
- [ ] Test end-to-end avec un vrai email SeLoger
- [ ] Variable POSTMARK_INBOUND_SECRET ajoutée sur Railway
