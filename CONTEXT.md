# CONTEXT.md — Immos · assistant closing Snapss · juin 2026

> Doc de développement, lue par l’agent qui code Immos sur la branche `mvp2`.
> Distingue **STABLE** (confirmé, construis dessus) de **TBD** (non confirmé, n’y touche pas tant que non résolu).

-----

## 1. Produit — ce qu’Immos doit faire

Immos est l’assistant de closing personnel d’Arthur, commercial chez **Snapss**
(plateforme de fidélité digitale B2B). Job d’Arthur : convertir des leads qualifiés
(issus d’un essai / d’ads) en clients payants, sur un cycle **long et suivi**
(warm call → relances → RDV → démo menée par Arthur → close). Ce ne sont pas des cold calls.

Immos n’est **pas un dictaphone**. À partir d’un **vocal WhatsApp post-appel** d’Arthur,
il doit déclencher des **actions** :

1. **Mettre à jour le CRM Snapss** — nouveau statut + note pour les fondateurs.
   → mode **propose-puis-confirme** : Immos annonce le changement, Arthur valide, puis écriture.
1. **Programmer un rappel** — ex. « rappeler Ahmed dans 2 j à 14h ». Le jour J :
   ping WhatsApp à Arthur + statut CRM passé à **À appeler** + note avec date/heure prévue.
1. **Rédiger un message** (brouillon, Immos n’envoie pas au prospect) — envoi de code promo
   (mois d’essai offert) ou récap post-call incluant la présentation.
1. **Brief matinal** (chaque matin) — organise la journée d’Arthur :
   leads sans réponse de la veille à relancer, RDV pris, nouveaux leads,
   le tout trié par **horaire adapté au secteur** (ex. ne pas appeler un resto entre 12h et 14h).

**Reco d’offre = binaire** (déduit du vocal) : gros besoin → offre avec app + beaucoup de
cartes ; petit besoin → offre lite (moins de cartes, pas d’app).

Avantage clé : Arthur est son propre pilote. La métrique de vérité = est-ce qu’Immos
lui fait closer plus. → **noter le taux de close de référence AVANT déploiement** pour
avoir un avant/après crédible.

-----

## 2. Le verrou actuel — `prospect_id` toujours NULL

C’est LE blocage à lever en premier. Aujourd’hui :

- Table `prospects` existe, table `calls` a une FK `prospect_id → prospects`… **jamais peuplée**.
- `calls/pipeline.js` insère un appel avec `status` + `whatsapp_message_id`, mais
  `prospect_id` reste NULL et le numéro du prospect n’est même pas stocké.
- Conséquence : **chaque appel est orphelin**, aucun lien avec un lead, aucune mémoire inter-appels.

Tant que `prospect_id` n’est pas rempli, Immos ne peut **pas** être une donna (pas de suivi
de lead dans la durée). La clé de rattachement = **l’ID lead renvoyé par l’API CRM Snapss**
(fallback : le téléphone du prospect). C’est la fondation de tout le reste.

-----

## 3. Enums Snapss — STABLE (calés sur le CRM réel)

À utiliser **verbatim**. Toute écriture CRM doit être validée contre ces listes.

**Statuts (pipeline, dans l’ordre)** :
`Nouveau` → `À appeler` → `Pas de réponse 1` → `Pas de réponse 2` → `Pas de réponse 3`
→ `RDV pris` → `No-show` → `Démo faite` → `À closer` → `Gagné` → `Perdu`

> `Pas de réponse N` = **nombre de tentatives d’appel** (1 essai = …1, 2 essais = …2).
> Immos lit le statut courant dans le CRM et **incrémente** (…1 → …2). Ne jamais deviner N à l’aveugle.

**Secteurs (7)** :
`Restaurant / Café` · `Coiffeur / Barbier` · `Institut / Spa` · `Coach / Salle de sport`
· `Boutique / Retail` · `Tatoueur` · `Autre commerce`

**Freins (5 catégories — le prospect en choisit exactement 2)** :

|Catégorie     |Libellé                                |
|--------------|---------------------------------------|
|MODERNISATION |Carte de fidélité papier dépassée      |
|CARTE FIDÉLITÉ|Aucun programme de fidélité aujourd’hui|
|RÉCURRENCE    |Trop de clients qui ne reviennent pas  |
|ACTIVATION    |Promos sans aucun impact               |
|CANAL DIRECT  |Ne communique pas avec ses clients     |


> Les frustrations sont déjà en clair dans le CRM → Immos les **lit**, ne les re-déduit pas.

-----

## 4. Ingestion CRM Snapss — À CRÉER

Snapss possède son propre CRM et crée l’**API à notre spec** (lecture + écriture).
Spec à demander/implémenter :

- **Lecture** d’un lead : `id` unique, `nom_enseigne`, `nom_contact`, coordonnées
  (tel + email), `secteur` (enum §3), `freins` (2 parmi §3), `statut` (enum §3),
  frustrations en clair.
- **Écriture** : modifier le `statut` d’un lead + ajouter une **note** (datée).
- Auth : clé API (à fournir par Snapss).

Données lead disponibles (STABLE, vu sur le CRM) : enseigne, contact, coordonnées,
secteur, 2 freins, statut. Voir fiche type : « Ahmed / Barbercheap / WELLNESS / À closer ».

-----

## 5. Module `calls/` — squelette gardé, cerveau à réécrire

**À CONSERVER (plomberie réutilisable)** :

- `shared/groq-client.js` — appel Groq + fallback auto 70b→8b (vide / timeout / 5xx).
- `calls/transcribe.js` — Deepgram, 2 retries, timeout 120 s.
- `formatTranscriptForLLM`, `extractFirstJSON`, stockage dans table `calls`, flag `analyse_partielle`.

**À RÉÉCRIRE ENTIÈREMENT** : le `SYSTEM_PROMPT` et le schéma JSON de `calls/analyze.js`.
L’actuel cible « vente de sites web + SEO en leasing » (Design-Me, LOCAM) → **legacy, à jeter**.

**Schéma JSON cible Snapss** (à implémenter dans le nouveau prompt) :

```
{
  "societe": <string|null>,
  "secteur": <enum secteurs §3 | null>,
  "freins_detectes": [<enum freins §3>],        // 0–2
  "temperature": "chaud"|"tiede"|"froid"|"indetermine",
  "taille_besoin": "gros"|"petit"|"indetermine", // gros→app+cartes / petit→lite
  "offre_suggeree": "app_complete"|"lite"|"indetermine",
  "statut_detecte": <enum statuts §3>,           // statut à écrire dans le CRM
  "next_action": <string|null>,
  "next_action_date": <ISO8601|null>,            // pour le rappel programmé
  "message_a_rediger": "code_promo"|"recap"|"aucun",
  "note_fondateurs": <string>,                   // note courte à pousser dans le CRM
  "resume_factuel": <string>                     // faits uniquement, aucun conseil
}
```

> Le user prompt = le transcript diarisé formaté. `temperature: 0.1`, `max_tokens: 8000`, `json: true`.

**⚠️ Validation = NON-NÉGOCIABLE (nouveau).** Aujourd’hui le JSON Groq B2B est stocké **brut,
sans aucune validation**. Acceptable quand il ne servait qu’à un texte WhatsApp — **inacceptable
maintenant** : ce JSON va écrire dans le CRM Snapss (qui n’est pas notre système). Avant toute
écriture CRM, valider que `statut_detecte` ∈ statuts §3, `secteur` ∈ secteurs §3,
`freins_detectes` ⊂ freins §3. Valeur hors-liste → ne pas écrire, demander à Arthur.

-----

## 6. Schéma Supabase

**Tables ACTIVES Snapss** (`db/migrations/020_calls.sql`) :

- `prospects` — `id`, `nom_entreprise`, `telephone`, `secteur`, … *(à aligner sur l’API CRM)*
- `calls` — `prospect_id` (FK → prospects, **À PEUPLER**), `status`, `audio_url`,
  `transcript_raw`, `transcript_diarized`, `utterances`, `metrics` (JSONB),
  `analysis` (JSONB), `whatsapp_message_id` (UNIQUE).

**Tables GELÉES** (legacy immo) : `agencies, agents, biens, acquereurs, jobs, dossiers_ab, dossier_ab, actions_suivi, timeline_events, tags, feedbacks…` → **ne pas toucher**.

**Bugs connus** (corriger seulement si la tâche le touche, sinon laisser) :

- Doublon de table `dossier_ab` vs `dossiers_ab` (legacy).
- `timeline_events` pointe vers `dossier_ab` (sans s) alors que l’app écrit dans `dossiers_ab`.

-----

## 7. Robustesse (état réel)

- **Transcription** : Deepgram → fallback ; vide (<10 car) géré. B2B : 2 retries, timeout 120 s.
- **Groq** : fallback 70b→8b (vide / timeout 15 s / 5xx, pas 4xx). 2 échecs → `GROQ_UNAVAILABLE`.
- **Dédup webhooks WhatsApp** : robuste (table `whatsapp_messages_processed`, onConflict atomique, TTL 24 h).
- **Texte au lieu de vocal** : actuellement retombe en message normal **sans dire « j’attendais un vocal »**.
  → à améliorer : message explicite quand un vocal est attendu.

-----

## 8. Ordre de build recommandé

1. **Ingestion API CRM (lecture) + peuplement `prospect_id`** — le verrou (§2).
1. **Vocal post-call → analyse Snapss → MAJ CRM (propose/confirme) + note fondateurs.**
1. **Rappels programmés** — `next_action_date` → ping jour J + statut `À appeler` + note date/heure.
1. **Brief matinal** — adapter `cron/` (non-réponses + RDV + nouveaux leads, horaires par secteur).
1. **Rédaction messages** — code promo / récap.
1. *Plus tard* : envoi auto des messages, enrichissement web (site + avis Google). **Pas avant.**

> Immos est déjà une donna utile dès l’étape 2.

-----

## 9. Infra

- Repo `origin` : `github.com/DEDVPIMMOS/Immobilier-mvp1` · `gitlab` : `gitlab.com/awtznation/immobilier-mvp1`
  (les deux nommés « mvp1 » par legacy ; **aucune branche mvp1 n’existe**).
- Branches réelles : `main`, **`mvp2`** (courante, pivot Snapss), 2 `feature/*`.
  `main` et `mvp2` ont **divergé sans ancêtre commun** (main = doc/CRM immo « Phase 3»).
  → **`main` est legacy. Ne jamais s’y référer ni y commiter.**
- URL prod : `https://immobilier-mvp2-production.up.railway.app`
  *(le « production-production » qui traîne dans `docs/` est une faute de copier-coller — ignorer.)*
- Supabase ref : `fiideudnmdeuwlmyhiut`.

-----

## 10. Pricing & commission Snapss

**Pricing** (annuel) : Plus 49 €/mois · Enterprise 89 €/mois · Ultimate 499 €/mois
(mensuel sans engagement : 59 / 107 / 599). *(Écart annuel/mensuel ≈ 17 %, pas 20 %.)*

**Commission Arthur — TBD (en attente du dirigeant)** : structure annoncée = « sans engagement
= 2× le mensuel » / « trimestriel ou annuel = 30 % du total », mais **non résolu** :
one-shot ou récurrent ? clawback si résiliation rapide ? règle d’arrondi ?
→ **Ne pas coder de calculateur de commission tant que ce n’est pas confirmé.**

-----

## 11. TBD — en attente de confirmation (ne pas construire dessus)

- Clé API CRM Snapss (read+write) + format exact de l’`id` lead.
- Source des **codes promo** (code fixe ? généré par client ? accessible via API ?).
- Structure de commission + arrondi (§10).
- Cadre relation/data avec Snapss (statut d’Arthur, propriété de l’outil, RGPD).

-----

## 12. Variables d’environnement

`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`,
`GROQ_API_KEY`, `DEEPGRAM_API_KEY`,
`WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`,
`WHATSAPP_APP_SECRET`, `JWT_SECRET`, `ADMIN_SECRET`, `APP_URL`
*(+ `SNAPSS_CRM_API_KEY`, `SNAPSS_CRM_BASE_URL` à ajouter à l’ingestion CRM)*
