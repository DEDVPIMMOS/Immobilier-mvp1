# CONTEXT.md — Immos · assistant closing Snapss · juin 2026

> Doc de développement, lue par l'agent qui code Immos sur la branche `mvp2`.
> Distingue **STABLE** (confirmé, construis dessus) de **TBD** (non confirmé, n'y touche pas tant que non résolu).

-----

## 1. Produit — ce qu'Immos doit faire

Immos est l'assistant de closing personnel d'Arthur, commercial chez **Snapss** (plateforme de fidélité digitale B2B). Job d'Arthur : convertir des leads qualifiés (issus d'un essai / d'ads) en clients payants, sur un cycle **long et suivi** (warm call → relances → RDV → démo menée par Arthur → close). Ce ne sont pas des cold calls.

**Interface unique = le vocal WhatsApp.** Arthur ne tape pas, il dicte. Immos ne fonctionne PAS en écoute continue : il agit à chaque vocal reçu. Trois types de vocaux :

- **vocal planning du matin** : Arthur dicte sa journée (« 8h20 André de Barbercheap, 8h45 Louis de … »)
- **vocal post-call** : Arthur raconte comment l'appel s'est passé
- **vocal d'imprévu** : « André n'a pas répondu », « le call a duré, j'ai pu faire que Louis »

À partir de ces vocaux, Immos déclenche des **actions** :

1. **Mettre à jour le CRM Snapss** — nouveau statut + note pour les fondateurs. → mode **propose-puis-confirme** : Immos annonce le changement, Arthur valide, puis écriture.
1. **Organiser / réorganiser la journée** (voir §1bis).
1. **Programmer un rappel** — ex. « rappeler Ahmed dans 2 j à 14h ».
1. **Rédiger un message** (brouillon → Arthur valide → puis envoi). Pas d'auto-send V1.

**Reco d'offre = binaire** (déduit du vocal) : gros besoin → offre avec app + beaucoup de cartes ; petit besoin → offre lite (moins de cartes, pas d'app).

Avantage clé : Arthur est son propre pilote. La métrique de vérité = est-ce qu'Immos lui fait closer plus. → **noter le taux de close de référence AVANT déploiement** pour avoir un avant/après crédible.

-----

## 1bis. Logique de journée (le cœur « donna »)

Immos organise la journée d'Arthur et la **recalcule à chaque vocal**, pas une fois le matin.

**Sources du planning :**

- **Brief matinal** : à l'arrivée, Immos pull l'API (`GET /leads`) → nouveaux leads, leads non répondus la veille (NRP_1/2/3), RDV du jour (RDV_PRIS). Il propose un ordre d'appels priorisé par statut + fenêtre horaire du secteur (§11bis).
- **Planning dicté par Arthur** : ses RDV et l'ordre qu'il veut. C'est la source de vérité des heures (voir question ouverte §4 : l'heure de RDV n'est peut-être pas dans l'API).

**Nature des créneaux = RDV souples.** Le prospect est dispo à l'heure convenue, mais un léger retard n'est pas un drame. Donc Immos :

- garde les heures dictées comme cible, signale le retard (« il est 8h28, André t'attendait à 8h20 ») mais ne décale pas de force un RDV ;
- ne réorganise librement que le **temps libre entre les RDV** : il y case des leads à rappeler ;
- si un call déborde et mange un trou, il sacrifie les rappels optionnels, jamais les RDV convenus.

**Recalcul sur l'heure réelle.** Immos lit le timestamp du vocal WhatsApp et le compare au planning prévu. Exemple : planning 8h10 Manuel / 8h20 André / 8h45 Louis ; André ne répond pas → Immos propose des rappels pour le trou jusqu'à 8h45 ; Arthur dicte « j'ai pu faire que Louis, c'est un close » → Immos note le close, recale les rappels non faits.

**Ton.** Immos propose, encaisse ce qui a été fait, recale sans culpabiliser Arthur. Pas de représentation en boucle de la même action ratée. Assistant, pas boss.

**Matching lead.** Arthur dicte toujours nom + nom entreprise (« André de Barbercheap »). Immos matche ça à un lead de l'API. Garde-fou : si aucune correspondance claire, Immos demande confirmation AVANT d'écrire dans le CRM — jamais d'écriture sur un lead incertain.

-----

## 2. Le verrou `prospect_id` — clé de rattachement RÉSOLUE

État de départ : table `calls` a une FK `prospect_id → prospects` jamais peuplée (diagnostic : 1 call de test, `prospect_id` NULL ; table `prospects` vide ; FK réelle en base, ON DELETE NO ACTION ; RLS désactivé donc écriture service-role libre).

**Clé de rattachement = l'`id` du lead renvoyé par l'API CRM Snapss (`GET /leads`).** Plus besoin de capturer le numéro du prospect : Immos matche le vocal d'Arthur (nom + entreprise) à un lead de l'API, récupère son `id`, et le stocke dans `calls.prospect_id`.

Le numéro WhatsApp de l'expéditeur = Arthur, jamais le prospect. **Ne pas l'utiliser comme clé.**

Tant que `prospect_id` n'est pas peuplé, pas de mémoire inter-appels (pas de donna). C'est la fondation : tout call doit être rattaché à un lead via son `id` Snapss.

-----

## 3. Enums Snapss — STABLE

À utiliser **verbatim**. Toute écriture CRM doit être validée contre ces listes.

**Statuts pipeline — VALEURS API** (à écrire via `PATCH /leads/:id/status`), dans l'ordre :
`NOUVEAU` → `APPELER` → `NRP_1` → `NRP_2` → `NRP_3` → `RDV_PRIS` → `NO_SHOW` → `DEMO_FAITE` → `A_CLOSER` → `GAGNE` → `PERDU`

> ⚠️ Ce sont les **valeurs machine** de l'API, PAS les libellés affichés dans le CRM (« Nouveau », « À appeler », « Pas de réponse 1 », « RDV pris », « Gagné »…). Immos écrit la valeur machine, jamais le libellé français.
> `NRP_N` = nombre de tentatives d'appel (1 essai = `NRP_1`). Immos lit le statut courant via l'API et **incrémente** (`NRP_1` → `NRP_2`). Ne jamais deviner N à l'aveugle.

**Secteurs (7)** :
`Restaurant / Café` · `Coiffeur / Barbier` · `Institut / Spa` · `Coach / Salle de sport` · `Boutique / Retail` · `Tatoueur` · `Autre commerce`

**Freins (5 catégories — le prospect en choisit exactement 2)** :

|Catégorie     |Libellé                                |
|--------------|---------------------------------------|
|MODERNISATION |Carte de fidélité papier dépassée      |
|CARTE FIDÉLITÉ|Aucun programme de fidélité aujourd'hui|
|RÉCURRENCE    |Trop de clients qui ne reviennent pas  |
|ACTIVATION    |Promos sans aucun impact               |
|CANAL DIRECT  |Ne communique pas avec ses clients     |

> Les frustrations sont déjà en clair dans le CRM → Immos les **lit**, ne les re-déduit pas.

-----

## 4. API Partenaire Snapss — STABLE (documentée)

REST, JSON, authentifiée par clé. Une clé = un affilié, périmètre = ses propres données.

- **Base URL** : `https://cms-api.snapss.io/snapss-crm/api/partner/v1`
- **Auth** : header `Authorization: Bearer <clé>` (clé en env var `SNAPSS_CRM_API_KEY`, jamais en dur).
- **Rate limit** : 60 req/min/clé → au-delà `429`. Espacer / paginer le brief matinal.
- **Erreurs** : `401` clé invalide/révoquée · `404` ressource absente ou hors périmètre · `429` trop de requêtes · `400` corps invalide.

**Lecture :**

- `GET /me` — profil affilié (nom, rôle, code parrainage).
- `GET /dashboard` — stats : leads, clients, gains en attente/payés.
- `GET /leads` — pipeline avec statut. Source des leads + de l'`id` (→ `prospect_id`).
- `GET /leads/:id` — détail d'un lead + historique des notes.
- `GET /commissions` — commissions (montant, statut, période).
- `GET /retention-bonus` — bonus de rétention : à venir / débloqués / versés.
- `GET /trials` — clients en période d'essai.
- `GET /payouts` — historique des versements.

**Écriture :**

- `PATCH /leads/:id/status` — corps `{ "statut": "RDV_PRIS" }` (valeurs §3).
- `POST /leads/:id/note` — corps `{ "note": "…" }`.
- `POST /leads/:id/close` — crée le client ET la commission. Champs : `mrr` (requis), `plan`, `billingMonths` (1=mensuel, 12=annuel), `setupFee`, `promoType` (trial_7d/free_month/discount, combinables CSV), `discountPct`, `discountPermanent`, `freeCards`.

Les codes promo sont des `promoType` typés, pas des codes à générer. Résout l'ancien TBD. Le retention-bonus est natif dans le système Snapss (`GET /retention-bonus`) → la logique de palier de rétention n'est pas à coder côté Immos, elle existe déjà côté Snapss.

> ⚠️ **`close` est gelé** tant que la structure de commission n'est pas écrite (§10). `POST /leads/:id/close` déclenche le calcul de commission dans le système Snapss. Ne pas automatiser de close via Immos avant accord écrit sur la com — sinon on clôture dans un barème non validé. V1 : close manuel par Arthur dans le portail.

**Question ouverte (à vérifier au 1er appel lecture)**

`GET /leads/:id` sur un lead `RDV_PRIS` renvoie-t-il l'heure du RDV ?
- Si oui → Immos lit l'heure via l'API, planning auto.
- Si non → l'heure vient du vocal d'Arthur (il la dicte), Immos devient source du planning. Test inoffensif (lecture seule) à faire en premier.

-----

## 5. Module `calls/` — squelette gardé, cerveau à réécrire

**À CONSERVER (plomberie réutilisable)** :

- `shared/groq-client.js` — appel Groq + fallback auto 70b→8b (vide / timeout / 5xx).
- `calls/transcribe.js` — Deepgram, 2 retries, timeout 120 s.
- `formatTranscriptForLLM`, `extractFirstJSON`, stockage dans table `calls`, flag `analyse_partielle`.

**À RÉÉCRIRE ENTIÈREMENT** : le `SYSTEM_PROMPT` et le schéma JSON de `calls/analyze.js`. L'actuel cible « vente de sites web + SEO en leasing » (Design-Me, LOCAM) → **legacy, à jeter**.

**Schéma JSON cible Snapss** (à implémenter dans le nouveau prompt) :

```
{
  "lead_evoque": <string|null>,                  // "nom + entreprise" dicté par Arthur
  "societe": <string|null>,
  "secteur": <enum secteurs §3 | null>,
  "freins_detectes": [<enum freins §3>],         // 0–2
  "temperature": "chaud"|"tiede"|"froid"|"indetermine",
  "taille_besoin": "gros"|"petit"|"indetermine", // gros→app+cartes / petit→lite
  "offre_suggeree": "app_complete"|"lite"|"indetermine",
  "statut_detecte": <enum statuts API §3>,        // VALEUR MACHINE (ex. "DEMO_FAITE")
  "next_action": <string|null>,
  "next_action_date": <ISO8601|null>,
  "message_a_rediger": "code_promo"|"recap"|"aucun",
  "note_fondateurs": <string>,
  "resume_factuel": <string>                       // faits uniquement, aucun conseil
}
```

> Le user prompt = le transcript diarisé formaté. `temperature: 0.1`, `max_tokens: 8000`, `json: true`.

**⚠️ Validation = NON-NÉGOCIABLE.** Aujourd'hui le JSON Groq B2B est stocké brut, sans validation. Inacceptable maintenant : ce JSON pilote des écritures dans le CRM Snapss (qui n'est pas notre système). Avant toute écriture API, valider que `statut_detecte` ∈ statuts API §3, `secteur` ∈ secteurs §3, `freins_detectes` ⊂ freins §3. Hors-liste → ne pas écrire, demander à Arthur. + matching lead incertain → confirmer avant d'écrire (§1bis).

-----

## 6. Schéma Supabase

**Tables ACTIVES Snapss** (`db/migrations/020_calls.sql`) :

- `prospects` — `id`, `nom_entreprise`, `telephone`, `secteur`, … *(à aligner sur l'API CRM)*
- `calls` — `prospect_id` (FK → prospects, **À PEUPLER**), `status`, `audio_url`, `transcript_raw`, `transcript_diarized`, `utterances`, `metrics` (JSONB), `analysis` (JSONB), `whatsapp_message_id` (UNIQUE).

**Tables GELÉES** (legacy immo) : `agencies, agents, biens, acquereurs, jobs, dossiers_ab, dossier_ab, actions_suivi, timeline_events, tags, feedbacks…` → **ne pas toucher**.

**Bugs connus** (corriger seulement si la tâche le touche, sinon laisser) :

- Doublon de table `dossier_ab` vs `dossiers_ab` (legacy).
- `timeline_events` pointe vers `dossier_ab` (sans s) alors que l'app écrit dans `dossiers_ab`.

-----

## 7. Robustesse (état réel)

- **Transcription** : Deepgram → fallback ; vide (<10 car) géré. B2B : 2 retries, timeout 120 s.
- **Groq** : fallback 70b→8b (vide / timeout 15 s / 5xx, pas 4xx). 2 échecs → `GROQ_UNAVAILABLE`.
- **Dédup webhooks WhatsApp** : robuste (table `whatsapp_messages_processed`, onConflict atomique, TTL 24 h).
- **Texte au lieu de vocal** : actuellement retombe en message normal **sans dire « j'attendais un vocal »**. → à améliorer : message explicite quand un vocal est attendu.

-----

## 8. Ordre de build recommandé

1. **Test API lecture seule** — `GET /me`, `GET /leads`, `GET /leads/:id` sur un `RDV_PRIS`. Vérifie l'auth, la forme des leads, l'`id`, et si l'heure de RDV est dans la réponse (§4).
1. **Client API Snapss** (`SNAPSS_CRM_API_KEY` en env) + **peuplement `prospect_id`** : matching vocal (nom+entreprise) → lead → `id` → `calls.prospect_id`. Le verrou (§2).
1. **Cerveau `analyze.js`** : nouveau prompt + schéma JSON Snapss (§5) + validation enums. Testable seul en redictant un vrai vocal. Purger en parallèle la section LOCAM de `feedback.js`.
1. **Vocal post-call → MAJ CRM** (`PATCH status` + `POST note`) en propose-puis-confirme.
1. **Logique de journée (§1bis)** : brief matinal (pull API, priorisation, créneaux secteur) + recalcul à chaque vocal + remplissage de trous. Base : module `cron/`.
1. **Rédaction de messages** (code_promo / recap) → brouillon, validation, puis envoi.
1. *Plus tard* : auto-send, close via API (après accord com écrit), enrichissement web.

> Immos est déjà une donna utile dès l'étape 3.

**Méthode git** : tâches qui touchent au pipeline ou au CRM → feature branch puis merge dans `mvp2` après relecture. **Pas de push direct sur `mvp2`** (= auto-deploy Railway en prod).

-----

## 9. Infra

- Repo `origin` : `github.com/DEDVPIMMOS/Immobilier-mvp1` · `gitlab` : `gitlab.com/awtznation/immobilier-mvp1` (les deux nommés « mvp1 » par legacy ; **aucune branche mvp1 n'existe**).
- Branches réelles : `main`, **`mvp2`** (courante, pivot Snapss), 2 `feature/*`. `main` et `mvp2` ont **divergé sans ancêtre commun** (main = doc/CRM immo « Phase 3»). → **`main` est legacy. Ne jamais s'y référer ni y commiter.**
- URL prod : `https://immobilier-mvp2-production.up.railway.app` *(le « production-production » qui traîne dans `docs/` est une faute de copier-coller — ignorer.)*
- Supabase ref : `fiideudnmdeuwlmyhiut`.

-----

## 10. Pricing & commission Snapss

**Pricing** (annuel) : Plus 49 €/mois · Enterprise 89 €/mois · Ultimate 499 €/mois (mensuel sans engagement : 59 / 107 / 599). *(Écart annuel/mensuel ≈ 17 %, pas 20 %.)*

**Commission Arthur — TBD (en attente du dirigeant)** : structure annoncée = « sans engagement = 2× le mensuel » / « trimestriel ou annuel = 30 % du total », mais **non résolu** : one-shot ou récurrent ? clawback si résiliation rapide ? règle d'arrondi ? → **Ne pas coder de calculateur de commission tant que ce n'est pas confirmé.**

-----

## 11. TBD — en attente (ne pas construire dessus)

- **Structure de commission + propriété d'Immos** : à acter PAR ÉCRIT avec Henri avant toute écriture CRM en production, et surtout avant tout close via API (§10).
- **Heure de RDV** dans `GET /leads/:id` : à vérifier au test API (§4).
- **Cadre data/RGPD** : engagement écrit (données utilisées pour le closing Snapss uniquement).
- *Résolus depuis la doc API* : clé API (obtenue, à régénérer si exposée), `id` lead, source des codes promo (`promoType`), statuts machine, retention-bonus natif.

-----

## 11bis. Créneaux d'appel par secteur (pour la priorisation §1bis)

Horaires de référence d'Arthur (à respecter pour l'ordre d'appels) :

|Secteur               |Bon créneau                                    |
|----------------------|-----------------------------------------------|
|Restaurant / Café     |9h30–11h · 14h30–17h30                         |
|Coiffeur / Barbier    |12h30–14h · 19h–20h                            |
|Coach / Salle de sport|pas de créneau idéal → appelable un peu partout|
|Food truck (Resto)    |à partir de 14h30                              |

Institut / Spa, Boutique / Retail, Tatoueur, Autre commerce : pas de fenêtre stricte définie pour l'instant → traiter comme « appelable en journée », à affiner avec Arthur.

-----

## 12. Variables d'environnement

`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `GROQ_API_KEY`, `DEEPGRAM_API_KEY`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `JWT_SECRET`, `ADMIN_SECRET`, `APP_URL` *(+ `SNAPSS_CRM_API_KEY`, `SNAPSS_CRM_BASE_URL=https://cms-api.snapss.io/snapss-crm/api/partner/v1`)*
