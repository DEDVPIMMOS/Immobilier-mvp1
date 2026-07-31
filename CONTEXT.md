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

- **Brief matinal** : à l'arrivée, Immos pull l'API (`GET /leads`) → nouveaux leads, leads non répondus la veille (NRP_1/2/3), RDV du jour (RDV_PRIS). Il propose un ordre d'appels priorisé par statut + fenêtre horaire du métier (§11bis).
- **Planning dicté par Arthur** : ses RDV et l'ordre qu'il veut. C'est la source de vérité des heures (voir §4 : l'heure de RDV n'est pas dans l'API).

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

## 3. Enums Snapss — STABLE (valeurs machine RÉELLES de l'API)

À utiliser **verbatim**. Immos parle français à Arthur mais lit/écrit les **codes machine** à l'API.

**Statuts pipeline — valeurs API** (`PATCH /leads/:id/status`, corps `{ "statut": "…" }`), dans l'ordre :
`NOUVEAU` → `APPELER` → `NRP_1` → `NRP_2` → `NRP_3` → `RDV_PRIS` → `NO_SHOW` → `DEMO_FAITE` → `A_CLOSER` → `GAGNE` → `PERDU`

> `NRP_N` = nombre de tentatives d'appel. Immos lit le statut courant via l'API et **incrémente** (`NRP_1` → `NRP_2`). Ne jamais deviner N à l'aveugle. (`NO_SHOW` et `DEMO_FAITE` valides mais absents des leads actuels — normal, pipeline jeune.)

**Secteur** — champ `secteur` (grande catégorie, 5 valeurs) : `RESTAURANT` · `WELLNESS` · `AUTRE` · `SERVICE` · `RETAIL` (peut être `null`)

**Métier** — champ `metier` (détail fin, 7 valeurs) : `restaurant` · `coiffeur` · `autre` · `institut` · `tatoueur` · `coach` · `retail` (peut être `null`)

> C'est `metier` (pas `secteur`) qu'il faut croiser avec les créneaux horaires §11bis.

**Frustrations** — champ `frustrations` (array, 0 à 2 codes, PAS « exactement 2 ») :

|Code API          |Libellé (pour Arthur)                  |
|------------------|---------------------------------------|
|`paper_card`      |Carte de fidélité papier dépassée      |
|`no_loyalty`      |Aucun programme de fidélité aujourd'hui|
|`no_return`       |Trop de clients qui ne reviennent pas  |
|`promos_no_impact`|Promos sans aucun impact               |
|`no_communication`|Ne communique pas avec ses clients     |

> `frustrations` n'apparaît que dans `GET /leads/:id`, pas dans la liste `GET /leads`. Immos les **lit** depuis l'API, ne les re-déduit pas. Un lead peut en avoir 0, 1 ou 2.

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

**Forme des réponses (relevé réel)**

- `GET /leads` → **array de leads** (pas d'enveloppe ; 543 au relevé du 2026-07-12). **12 champs/lead** : `id` (uuid), `nom`, `email`, `telephone` (formats variables), `entreprise`, `secteur`, `statut`, `createdAt`, `rdvAt`, `segment`, `metier`, `paymentPending`. **Pas de `frustrations` ici.**
- `GET /leads/:id` → enveloppe **`{ lead, notes, deal }`**. `lead` a en plus : `frustrations` (array de codes §3), `website`, `affiliateId`, `convertedAt` ; mais **pas** `paymentPending` (`rdvAt` y est aussi, comme dans la liste). `notes` = array `{ id, action, createdAt }`. `deal` souvent `null`. → Pour les frustrations et les notes, taper `GET /leads/:id`, pas la liste.

> **Frustrations — récupération À LA DEMANDE (pas de batch).** L'API n'expose `frustrations` que sur `GET /leads/:id`, jamais sur `GET /leads` → **aucun endpoint batch**. Faire un `GET /leads/:id` par lead à chaque sync (1076 leads) serait absurde (rate-limit + latence). Retenu : le tunnel (`tunnel.js`, message de sprint) charge le détail **une fois par lead affiché** et la MÊME réponse sert la dernière note ET les frustrations (piggyback, 0 appel réseau en plus). Rendu = liste à puces (codes → libellés via `snapss/frustrations.js`) sous la ligne segment ; la liste est persistée dans `prospects.frustrations` (jsonb, vraie liste de chaînes) — la sync en masse ne l'écrase jamais (clé omise si absente). Vides côté API → warning `frustrations vides pour lead {id}` ; fetch KO → warning + repli sur la valeur persistée, **l'envoi n'est jamais bloqué**. Taux mesuré sur 65 leads réels : ~90 % avec frustrations, **0 échec de fetch**, latence ~0,7-1,2 s/lead (dominée par l'espacement anti rate-limit du client).

**`rdvAt` est INSCRIPTIBLE (vérifié 2026-07-15)** : `PATCH /leads/:id/status` accepte `{ statut, rdvAt }` (ISO 8601 **vrai UTC** — preuve : note « RDV demain à 17h30 » → `15:30Z`). Un PATCH **sans** la clé `rdvAt` PRÉSERVE la valeur ; un `rdvAt: null` explicite l'EFFACE → ne jamais envoyer null (garde dans `client.patchLeadStatus`). Depuis 2026-07-15, `crm-sync.syncConfirmedCall` pousse `rdvAt` au CRM quand un call confirmé donne RDV_PRIS avec heure précise (`rdvAtPourCrm`, jamais de T00:00 inventé), sous le même garde `SNAPSS_CRM_WRITE_MODE`. Le champ calendrier Snapss devient la source de vérité partagée. **Les notes de `GET /leads/:id` ont un `createdAt` PEUPLÉ** (ISO UTC, vérifié sur notes réelles) — utilisé pour ancrer les échéances relatives (§ci-dessous).

**Échéances de rappel des APPELER (2026-07-15, `snapss/echeance-notes.js`)** — le trieur lit la dernière vraie note des APPELER (« rappeler en septembre », « dans 15 jours », « 10/07 », « mercredi semaine prochaine »…) et en extrait une échéance **déterministe** (regex, ancrée sur le `createdAt` de la note, doute → null, gates anti-faux-positifs : mot d'intention de rappel OU note courte, exclusions passé/contexte, bornes -13/+24 mois). Persistée dans `prospects.date_relance` LOCALE (jamais d'écrasement d'une date dictée, jamais d'écriture CRM), passe async post-`refreshCache` (40 max, TTL 6 h). Effets : échéance FUTURE → le lead sort de la file du jour et revient à sa date ; échéance ÉCHUE → rang **APPELER_MUR (0.5)**, devant les NOUVEAU ; sans échéance datable → comportement historique (rang 5, défaut +7 j). L'échéance est **consommée** par un appel abouti (`applyLocalScheduling` remet null, préservée sur NRP) ; une note antérieure au dernier appel n'est jamais ré-extraite. Mesuré en réel : 36/88 APPELER datables, 8 sortis de la file du jour. Test : `node scripts/test-echeance-notes.js`.
**Rafraîchissement des échéances ÉCHUES (2026-07-21 nuit, fix « Mac Burger »)** : la passe re-examine AUSSI les APPELER à `date_relance` échue/du jour (avant, seuls les `date_relance` NULL étaient traités → une note CRM ajoutée DIRECTEMENT dans Snapss n'était jamais relue et le lead restait épinglé au rang 0.5 à vie sur une vieille date). Une note plus récente que `dernier_appel_at` **+ 5 min de tolérance** (la note qu'Immos poste lui-même après un CR arrive ~1,4 s après — sans tolérance il ré-extrairait, voire annulerait, ses propres échéances dictées) REMPLACE la date échue par la nouvelle échéance extraite, ou la met à **NULL** si le texte n'est pas datable (retour au rang ordinaire). Écritures LOCALES en compare-and-swap (`.is null` / `.eq` ancienne valeur — une date dictée pendant la passe n'est jamais écrasée) ; les dates FUTURES ne sont pas re-vérifiées (économie d'API : elles redeviennent éligibles à leur échéance, donc rattrapées en ≤ 1 TTL). Coût 0 LLM (regex), réseau borné inchangé (40/passe, 1,1 s/appel), échus traités en premier. Réservé aux APPELER — un RDV_PRIS « jour seul » (date_relance partagée) n'est JAMAIS touché. Vérifié en réel : Mac Burger (relance échue 19/07, note du 21/07 « rappl fin d'année ») → 2026-12-01, sorti de la file. Au passage : comptage « nouveaux » du log de sync corrigé (le `.in()` sur ~1000 IDs échouait en silence → « 670 nouveaux » à tort ; chunks de 200 + erreurs vérifiées, comptage inconnu → `null`/« ? », jamais un faux chiffre).

> ⚠️ **TEMPORAIRE (2026-07-29, urgent Arthur)** : `trieur.js` exclut **tous** les `APPELER` du sprint (rang 0.5 ET rang 5), le temps de corriger un bug `date_relance`. Code de rang existant **intact** (non supprimé) — une seule ligne d'exclusion précoce dans la boucle de `trierFile`, marquée `// TEMPORAIRE : APPELER exclus du sprint — à réactiver après fix date_relance`. À retirer ce soir pour réactiver le comportement ci-dessous. Vérifié ad hoc (`trierFile` appelé directement avec des leads APPELER mûr/ancienneté/ordinaire + les autres statuts) : 0 APPELER en sortie, non-régression OK sur A_CLOSER/NOUVEAU/NO_SHOW/NRP_1/2/3.

**ORDRE FINAL des rangs du trieur (Arthur 2026-07-21, re-séparé le soir)** : A_CLOSER 0 (bypass fenêtre) · **RAPPEL EXPLICITEMENT DEMANDÉ 0.5** (le prospect a fixé une échéance précise, échue/aujourd'hui — quasi-RDV, DEVANT les NOUVEAU) · NOUVEAU 1 · NO_SHOW 2 · **MÛR PAR ANCIENNETÉ 3** (déduit d'une attente active ≥ 14 j) · NRP_1 4 · NRP_2 ET APPELER ordinaires 5 · NRP_3 6. RDV_PRIS gérés à part par leur heure. Fenêtres métier inchangées. Gating `date_relance` : FUTURE → en réserve jusqu'à sa date · échue/aujourd'hui → rang 0.5 · NULL → inclus au rang ordinaire (jamais exclu faute de donnée) + warning de mesure par sync. **Tri secondaire À RANG ÉGAL (2026-07-21 nuit)** : un lead dont le métier a une fenêtre stricte OUVERTE à cet instant (resto/coiffeur/institut/retail/garage-par-nom) passe devant les leads « journée » (tatoueur/coach/autre/null) de même rang ; jamais entre rangs différents ; hors fenêtre active → comportement historique. Test : `node scripts/test-fenetre-priorite.js`.

**⚠️ `date_relance` est PARTAGÉE entre deux usages** (décision Arthur 2026-07-21, pas de colonne dédiée) : échéance de rappel d'un **APPELER**, ET jour d'un **RDV_PRIS « jour seul »** (règle 0a : jour convenu sans heure, `rdv_datetime` null). Le **statut du lead départage**. Consommateurs : trieur (rang 0.5 / réserve pour APPELER, interruption au jour pour RDV_PRIS), briefings rdv-cron/greeting (« à caler avec X », jamais de rappel H-N sans heure), carte tunnel (« RDV aujourd'hui, heure à caler »).

**Fallback par ANCIENNETÉ — RESSERRÉ (2026-07-21)** : ne remontent (rang mûr 3) QUE les vraies **ATTENTES ACTIVES** — quelque chose d'extérieur va se débloquer (« attend que son graphiste finisse son logo », « attend un devis », « en attente de », « doit recevoir ») — quand la note a **≥ 14 j**, lissage 10 max. « Doit me rappeler »/« me recontacte » (à lui de revenir), recap/mail à envoyer, « veut réfléchir » → rang APPELER ordinaire ; négatifs gérés à la main. Signal 100 % en mémoire (`note_attente_le`), consommé par un appel. Apostrophes courbes `’` normalisées dans le fold. Mesuré en réel : 1 seul lead boosté sur 81 APPELER.

**Règle statut 0a (2026-07-21)** : un **JOUR PRÉCIS convenu, avec ou sans heure = RDV_PRIS** (« rappelez-moi mercredi » → RDV_PRIS). Sans heure : `rdv_datetime` reste null (jamais de T00:00), le JOUR va dans `date_relance` ; le trieur fait remonter ce « RDV jour seul » en interruption dès son jour (épinglé si passé jamais traité), carte « RDV aujourd'hui (heure à caler) ». Aucun jour précis (« à rappeler », « en septembre ») → APPELER. Les rappels/briefings RDV (rdv-cron) ne couvrent PAS les jour-seul (pas d'heure) — connu.

**CR HORS TUNNEL (2026-07-21, `snapss/cr-libre.js`)** : commande « cr [prénom] [entreprise] » ou « cr [téléphone] » à tout moment de repos (y compris entre deux cartes d'un sprint) → cible le lead avec le matching tolérant de redaction-command, puis le vocal suivant est rattaché à CE lead sans matching (mécanique du bouton Répondu). Chaîne existante (processCall → link → scheduling → crm-sync sous garde WRITE_MODE), sprint jamais touché (lead courant + compteur intacts), TTL 15 min, « annuler ». Hooks : routes.js (avant tunnel) + calls-handler (interception vocal). Test : `node scripts/test-cr-libre.js`.

**Numéros E.164 (2026-07-15, `snapss/phone.js`)** — source unique `toE164/waDigits/fmtTelephone` : tout numéro affiché (cartes tunnel) sort en `+33…` cliquable dans WhatsApp ; `sync.mapLead` stocke `prospects.telephone` en E.164 (repli brut) → fiche assistant et aval hérités sans toucher au code de Joachim ; le lien wa.me délègue à la même logique. 585/585 numéros réels normalisés. Test : `node scripts/test-phone.js [--live]`.

**Heure de RDV — champ `rdvAt` désormais PARTIELLEMENT peuplé (relevé 2026-07-13)**

Mise à jour : Snapss a commencé à remplir `rdvAt`. Relevé du 2026-07-13 : **5/51 `RDV_PRIS`** ont un `rdvAt` réel (ex. `2026-07-20T14:30:00.000Z`) — les plus récents ; les autres restent `null` (heure encore seulement dans le vocal d'Arthur / une note). ⚠️ **Deux formats coexistent** dans `rdv_datetime` : **UTC ISO tz-aware** (venu de `rdvAt`, ex. `…14:30:00Z`) et **naïf heure de Paris** (dicté au vocal, ex. `2026-07-20T14:30`). `snapss/rdv-time.js` les convertit tous deux en epoch absolu (le serveur tourne en UTC) — à utiliser pour toute comparaison/affichage d'heure de RDV, jamais un `slice` de chaîne.

**Features RDV/GAGNE dans le sprint (2026-07-13, tunnel + rdv-cron)** — F1a : l'heure du RDV s'affiche sur la carte de sprint (le trieur remonte déjà un `RDV_PRIS` avec `rdv_datetime` en tête à l'heure dite). F1b : rappel WhatsApp H-5min (`snapss/rdv-cron.js`) si aucun sprint actif, dedup, fail-closed par closer. F1c : briefing des RDV du jour (déclenché sur salutation « bonjour immos » par défaut, `rdv-greeting.js`, **commité le 2026-07-15** avec throttle de resync 5 min ; cron 8h en option `RDV_BRIEFING_CRON=on`). **F1e (2026-07-15)** : briefing de la VEILLE AU SOIR — à partir de 19h Paris (`RDV_BRIEFING_SOIR_HOUR`), une fois/jour/closer, liste des RDV du LENDEMAIN, silencieux si 0 RDV, `RDV_BRIEFING_SOIR=off` pour couper (`rdv-cron.runRdvBriefingSoir`). F1d : au clic NRP sur un lead `RDV_PRIS`, écriture **NO_SHOW** au lieu de NRP (`crm-sync.resolveNrpClick`, déterministe). **F2a** : clients `GAGNE` (présents dans `GET /leads`, 16 au relevé) ré-injectés dans le sprint en **rotation fixe 3 jours** (colonne locale `date_dernier_suivi_gagne`, migration 025) via une carte « suivi client » (bouton « Suivi fait » qui réarme la rotation, **sans** toucher au statut CRM). **F2b GELÉ** : nb de cartes distribuées + date de dernière collecte **non exposés par partner/v1** (vérifié : `/leads/:id`, `/retention-bonus`, `/trials`, `/dashboard`) → demande faite à l'équipe API.

`sync.js` (`mapLead`) mappe déjà `rdvAt` → colonne locale `rdv_datetime` (migration 022), **écriture seulement si non-null** : un `null` API n'écrase jamais un `rdv_datetime` dicté par Arthur, et « local récent gagne » est garanti en amont (exclusion de l'upsert des leads dont `dernier_appel_at` < 30 min). Le mapping s'activera **tout seul** le jour où Snapss remplira `rdvAt`. → **À remonter à Snapss** : câbler la valeur back-office « DATE & HEURE DU RDV » vers `rdvAt` de l'API partenaire v1.

-----

## 5. Module `calls/` — cerveau Snapss IMPLÉMENTÉ (juillet 2026)

**Plomberie conservée** :

- `shared/groq-client.js` — appel Groq + fallback auto 70b→8b (vide / timeout / 5xx).
- `calls/transcribe.js` — Deepgram, 2 retries, timeout 120 s.
- `formatTranscriptForLLM`, `extractFirstJSON`, stockage dans table `calls`, flag `analyse_partielle`.

**FAIT** : `SYSTEM_PROMPT` + schéma JSON Snapss dans `calls/analyze.js` (le legacy LOCAM est purgé). `validateAnalysis` valide chaque enum AVANT stockage (hors-liste → null + anomalie loggée). `STATUTS` est exporté (source de vérité réutilisée par `snapss/crm-sync` et `snapss/confirmation-brain`).

`note_fondateurs` est **structurée** en blocs `" · "` : `RDV: <date+heure>` (si RDV calé, jamais inventé) · `Offre: …` · `Relation: …` · `Prochaine action: …` · `Points clés: …` (fourre-tout factuel — aucune info dictée ne doit être perdue ; manquant → "à préciser").

**Schéma JSON Snapss** (implémenté) :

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
  "programme_existant": "aucun"|"papier"|"caisse"|"non_determine",  // interne ImmOS, jamais poussé à l'API Snapss
  "declic": <string|null>,                       // interne ImmOS, jamais poussé à l'API Snapss
  "resume_factuel": <string>                       // faits uniquement, aucun conseil
}
```

> Le user prompt = le transcript diarisé formaté. `temperature: 0.1`, `max_tokens: 8000`, `json: true`.

**⚠️ Validation = NON-NÉGOCIABLE.** Ce JSON pilote des écritures dans le CRM Snapss (qui n'est pas notre système). Implémenté : `validateAnalysis` (stockage) + re-validation dans `crm-sync` (écriture API). Hors-liste → ne pas écrire. Matching incertain → confirmer avant d'écrire (§1bis).

-----

## 5bis. Flux WhatsApp post-call — IMPLÉMENTÉ (modules `snapss/`)

**Tout vocal déclenche le CR** (la commande `/appel` est un no-op). Chaîne : vocal → `calls/pipeline` (transcription + analyse + persistance) → `snapss/matching` → confirmation → `snapss/crm-sync` → CRM.

- `snapss/matching.js` — matching par entreprise PUIS par **nom de contact** en repli (des leads Snapss n'ont pas d'entreprise, ex. lead WhatsApp entrant — Arthur dicte alors le nom de la personne). Comparaison **compacte** (`squash` : casse/accents/espaces neutralisés, "Unica Rouen" ≡ "UNICARouen"), sous-chaîne ≥ 4 car. des deux côtés (noms vides en base → jamais matchés par inclusion). Si aucun match : resync auto des leads depuis l'API (cooldown 2 min) puis un retry. Écrit `calls.prospect_id` (id INTERNE, jamais `snapss_id`).
- `snapss/confirmation-brain.js` — confirmation **conversationnelle** : pendant `attente_confirmation_lead`, tout texte non trivial et tout vocal est interprété par Groq (intents : confirmer / corriger / choix / annuler / nouveau_cr). Une correction met à jour `calls.analysis` (enums re-validés, note fusionnée de façon déterministe) puis re-propose. Un vocal qui *raconte* un appel = `nouveau_cr` → pipeline normal. **TTL 15 min** sur `pending_call` (sinon session coincée qui aspire les vocaux). Échec Groq → fallback messages simples, jamais de crash.
- `snapss/crm-sync.js` — écriture CRM APRÈS le « oui » explicite d'Arthur uniquement : `PATCH /leads/:snapss_id/status` + `POST /leads/:snapss_id/note`, puis resync `prospects.statut`. **NRP incrémenté depuis `prospects.statut` en base** (jamais NRP_1 en dur, cap NRP_3). **Jamais de `POST /close`** (§4). Garde-fou : `SNAPSS_CRM_WRITE_MODE` = `off` (simulation, défaut) / `allowlist` (+ `SNAPSS_CRM_WRITE_ALLOWLIST` de `snapss_id`) / `on`.
- `snapss/client.js` — lecture (`snapssGet`, lève) + écriture (`snapssWrite` → `{ ok, status, error }`, **ne lève jamais**). Espacement 1,1 s anti rate-limit + 1 retry sur 429.

**Dialer snapss** (`src/modules/dialer/`, backend prêt — **pas encore live**) :

- `POST /api/calls/initiate` (`X-Admin-Secret`) → Twilio appelle le lead (numéro FR/UK selon l'indicatif), bridge le closer, enregistre, AMD async.
- Webhook `/webhooks/twilio/call-status` (signé) → mp3 → Deepgram nova-2 diarize → Groq 70b (ou `DIALER_LLM=claude` opt-in) → table `calls` + `prospects.dernier_appel_*`.
- **Bloquants avant le premier appel** : compte Twilio + 5 vars `TWILIO_*` (§12), migration `020_dialer_calls.sql` passée dans Supabase.
- V1 mono-ligne volontaire — mesurer ~50 appels avant tout dialer parallèle.

-----

## 5ter. PIVOT AGENT CONVERSATIONNEL (2026-07-24, flag `IMMOS_AGENT`) — IMPLÉMENTÉ, OFF PAR DÉFAUT

**L'agent EST ImmOS** : tout texte libre (et vocal hors sprint) passe par un LLM 70b avec **tools**
qui décide — répondre, ou appeler un outil. Modules : `snapss/agent.js` (boucle tool-use, mémoire
5 échanges en session, anti-réentrance), `agent-tools.js` (9 outils encapsulant l'existant),
`agent-prompt.js` (prompt système + digest pipeline caché 3 min/closer via les briques exportées
de Joachim). `groq-client` supporte `opts.tools` (cascade 70b→Together→8b inchangée, vérifiée en
réel : les 429 Groq basculent sur Together sans dégât).

- **Flag `IMMOS_AGENT`** : `off` (défaut) = cascade historique STRICTEMENT identique · `on` =
  l'agent remplace l'assistant à intents + le fallback « J'ai pas capté ». À activer sur Railway.
- **Courts-circuits SANS LLM (inchangés)** : boutons, états de flux en cours (tunnel, rédaction,
  `attente_confirmation_lead`), vocaux de sprint, salutation pure (rdv-greeting), commandes exactes
  `recap/promo`, `cr`, `go/stop/reset` (fast-path regex conservé : zéro latence, même résultat).
- **Vocal hors sprint** : transcrit UNE fois → texte à l'agent → récit d'appel = outil
  `traiter_compte_rendu` (pipeline CR historique via `processCall(..., pretranscribed)`, pas de
  re-transcription) ; question = réponse directe. LLM down → repli CR historique, vocal jamais perdu.
- **Garde-fou CRM CÔTÉ CODE** : `mettre_a_jour_crm` n'écrit RIEN — il arme `agent_confirm_crm`
  (TTL 10 min) ; seul le « oui » du closer, traité en déterministe AVANT tout LLM (`agent.js`),
  écrit (writeStatut/postLeadNote, toujours sous `SNAPSS_CRM_WRITE_MODE`). Match ambigu → jamais
  de proposition d'écriture.
- **Mesures (test réel 2026-07-24)** : latence 0,6 s texte libre · ~2 s sprint NL · ~3 s question
  lead avec fetch · prompt ~2 500 tokens/appel (max ~3 350, outils + digest + historique inclus).
  Test : `node scripts/test-agent.js` (29 assertions).
- **Redondants en mode agent (code CONSERVÉ, décision Arthur en attente)** : `assistant.js`
  (routeur 8b + intents brief/nouveaux/stats/fiche/libre) et le fallback neutre de `routes.js` ne
  sont plus atteints quand le flag est `on`. Ne rien supprimer tant que le flag n'est pas définitif.

-----

## 6. Schéma Supabase

**Tables ACTIVES Snapss** (`db/migrations/020_calls.sql`) :

- `prospects` — `id`, `nom_entreprise`, `telephone`, `secteur`, … *(à aligner sur l'API CRM)*
- `calls` — `prospect_id` (FK → prospects, **À PEUPLER**), `status`, `audio_url`, `transcript_raw`, `transcript_diarized`, `utterances`, `metrics` (JSONB), `analysis` (JSONB), `whatsapp_message_id` (UNIQUE).
- `closers` (`db/migrations/024_closers.sql`) — mapping **multi-closer** : `numero_whatsapp` (PK, chiffres sans `+`), `snapss_api_key` (SENSIBLE), `nom`, `actif`, `created_at`, `updated_at`. **RLS activé sans policy** → lue uniquement par le backend (service-role). Clés JAMAIS en dur : seedées à la main dans Supabase. Voir §13.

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
- URL prod (VÉRIFIÉE 2026-07-10) : `https://immobilier-mvp2-production-production.up.railway.app` — **double `production`**, c'est bien la vraie URL du service Railway (répond 200 sur `/`). ⚠️ L'URL à un seul `production` (`immobilier-mvp2-production.up.railway.app`) **n'existe pas** : elle renvoie le fallback edge Railway « Application not found » (`x-railway-fallback: true`). Ne pas s'y fier.
- Supabase ref : `fiideudnmdeuwlmyhiut`.

-----

## 10. Pricing & commission Snapss

**Pricing (CORRIGÉ 2026-07-21 — les deux prix COEXISTENT, 29 ne remplace PAS 35)** : chaque palier a DEUX prix dans `catalog.paliers` — `prix` = mensuel SANS engagement (**35** / 59 / 107 / 599), le DÉFAUT et le seul présenté spontanément ; `prixAnnuel` = mensualité AVEC engagement annuel (**29** / 49 / 89 / 499), mentionné UNIQUEMENT sur demande explicite du closer (« intéressé par l'annuel », prix annuel cité dans la commande, retouche) — même règle de comportement que l'option app. Chemins : `options.annuel` (redaction → buildOffreData), `annuelDemande()` (redaction-command), injection du fait produit dans la passe de réécriture (retouche.js) quand l'instruction parle d'annuel. Allowlist du vérificateur de prix (`retouche.verifierPrix`, bloquant) : 0 / 0,55 / 0,75 / 29 / **35** / 49 / 50 / 59 / 89 / 107 / 300 / 390 / 499 / 599 €. Test : `node scripts/test-recap-annuel.js [--live]`.

**Catalogue produit** : `src/data/snapss-catalog.js` — source de vérité pour la rédaction de messages (offres lite/app en prix mensuels, chiffres clés, fonctionnalités app-only, intégrations, arguments par secteur, règles de closing). Le levier promo suit une **échelle de résistance** (`reglesClosing.leviersParResistance`, clé = `temperature`/`score_intention` du CR post-appel : chaud→cartes offertes, tiede→semaine offerte, froid→mois offert) — on n'escalade que si le prospect résiste.

**Module rédaction** : `src/modules/snapss/redaction.js` — `genererCodePromo` / `genererRecap` (brouillons WhatsApp prospect via Groq, catalogue injecté, signature = nom du closer passé en paramètre depuis `closer_id`, jamais en dur ; tiret long — interdit dans le prompt + filet de suppression en sortie). Le prompt **recap** porte des exigences de fond (`exigencesRecap`) : **vouvoiement par défaut** (tutoiement seulement si le CONTEXTE DE L'APPEL ou une retouche du closer l'indique explicitement — inversé le 2026-07-30, était tutoiement par défaut), explication du mécanisme en nommant le flyer perso + QR + Wallet + cumul, 1-2 exemples de notifs inventés pour le commerce (ce texte-là reste au tutoiement : c'est le message que LE COMMERÇANT enverrait à SES clients, pas Arthur au prospect), bénéfices concrets (pas de spec sèche), phrases courtes qui rythment, fin sèche (créneau + action, zéro formule creuse), corps étendu à 7-9 phrases / 300 mots max (était 4-5). Test : `node scripts/test-redaction.js`, `node scripts/test-recap-faouzi.js`.

**Personnalisation par programme de fidélité existant (2026-07-30)** : `analyze.js` extrait deux champs internes à ImmOS, **jamais poussés vers l'API Snapss** (comme `note_fondateurs`/`resume_factuel`, ils ne transitent pas par `crm-sync`) — `programme_existant` (`aucun`/`papier`/`caisse`/`non_determine`, défaut `non_determine` si Arthur n'en parle pas explicitement, jamais déduit du secteur/nom) et `declic` (l'élément précis qui a accroché le prospect pendant l'appel, ou `null`). `redaction.js` (`buildUserPrompt`) injecte ces deux champs + `note_fondateurs` dans le prompt recap, et `buildSystemPrompt` porte **3 modèles de référence** sélectionnés par le LLM selon `programme_existant` : « aucun » (enjeu = faire revenir un client qui coûte cher à acquérir), « papier » (reconnaît la carte à tampons existante sans la dénigrer), « caisse » (reconnaît le système de caisse — Zelty, SumUp, L'Addition… — sans jamais positionner Snapss comme un remplacement), + un modèle « non_determine » qui n'affirme rien sur la situation actuelle du prospect. **Ordre de priorité** : 1) AJOUT DEMANDÉ PAR LE CLOSER / RETOUCHES priment toujours sur le modèle, 2) DÉCLIC (si fourni, devient le fil conducteur du message, le modèle sert alors de squelette), 3) MODÈLE correspondant au programme existant. Test : `node scripts/test-redaction.js` (fixtures papier/caisse/non_determine, dont une avec déclic).

⚠️ **`retouche.js` ne repasse PAS par `buildSystemPrompt`** (boucle de retouche décrite ci-dessous) : `reecrireBrouillon` réécrit le texte déjà généré sur simple instruction, sans reconstruire le prompt recap. Les 3 modèles de référence et la sélection par `programme_existant` ne s'appliquent donc qu'à la génération INITIALE, jamais aux retouches successives d'un même brouillon. Connu et assumé pour l'instant.

**Commande à la demande** : `src/modules/snapss/redaction-command.js` — texte WhatsApp en **langage naturel** contenant recap|promo **n'importe où** (ex. « Ok je veux un recap pour Léo de Le Fauteuil à 35, 59 et 107 €, parle-lui de l'app »). Déclencheur = mot entier (ne capte pas « promotion »). Interprété par Groq **8b** (`extractIntent` → JSON `{type, nom, entreprise, instruction_additionnelle}`), puis résolution sur la table `prospects` : exact (nom+entreprise) → approximatif proposé (typo/ordre/noms collés/sous-ensemble de mots) → liste numérotée si ambigu → refus si rien ; état de session `attente_redaction` (TTL 15 min).
  - **Plans lus en CODE** (pas par le 8b, peu fiable) : `plansMentioned` = tous les prix 35/59/107/599 cités, dans l'ordre, dédupliqués. 1 plan → offre forcée (via `PLANS_FORCABLES`, 59 = lite sauf si `offre_suggeree=app_complete`). **2+ plans → mode multi-paliers** (`choisirOffres`) : présentation en gamme, chaque prix à son palier naturel via `MULTI_PLAN_MAP` (**app dès 59 €**), l'app n'est jamais attribuée au lite. Résout le conflit lite-vs-app quand le closer cite plusieurs offres + demande l'app.
  - **Matching tolérant** (`matchLevel`) : recouvrement de tokens (≥ 60 % des mots saisis retrouvés dans le nom en base, chaque mot à ± 1-2 fautes de Levenshtein près) → gère nom partiel + faute de frappe (« DIAMON LOUNGE » ↔ « CHICHA / DIAMOND LOUNGE 91 »). Tout non-exact reste **proposé/listé**, jamais auto-utilisé.
  - **Boucle de retouche** (`handleRedactionRetouche`, état `attente_retouche_redaction`) : après un brouillon, la remarque suivante d'Arthur (« tutoie », « plus court », « termine par … », « ajoute … ») est empilée dans `retouches` et le brouillon est **régénéré** (les retouches priment sur le style par défaut dans le system prompt). Approbation seule (« c'est bon », « parfait ») → sort de la boucle (pas d'auto-envoi). Une nouvelle commande recap/promo remplace la retouche en cours. TTL 15 min.
  - **Priorité de routing** : dans `routes.js`, `handleRedactionCommand` est appelé **avant** les handlers d'état (`attente_confirmation_lead`, `attente_redaction`) — une commande recap/promo PRÉEMPTE toute confirmation en cours (dont une confirmation de CR post-appel), sinon elle serait avalée comme nom d'entreprise par `handleLeadConfirmation` et partirait en boucle. `handleRedactionCommand` accepte de remplacer `attente_confirmation_lead` et nettoie `pending_call`. Le « non » du flux rédaction sort proprement (jamais de boucle). ⚠️ La boucle infinie du « non » sur un nom d'entreprise brut vit dans `calls-handler.js` `handleLeadConfirmation` (fichier Arthur, non corrigé ici — seul le chemin commande-rédaction est protégé). Test : `node scripts/test-redaction-preempt.js`.
  - **Lien wa.me** dans un **second message** juste après le brouillon (`buildDraftReply` renvoie `reply` + `linkMessage` ; `generateAndSend` envoie les deux à la suite) — le brouillon reste propre, l'URL de ~800 car ne le pollue pas. Ligne « Lien direct pour envoyer à <prénom> ». `waLink` + `normalizePhone` : pré-remplit le message vers le numéro du lead (`prospects.telephone`, porté dans resolveLead/candidats/pending). Normalisation → format international sans `+` ni 0 initial (`0673059690` / `+33 6 73…` → `33673059690`, défaut FR 33). Message URL-encodé (`encodeURIComponent` : accents, `\n`, €). Pas de numéro → mention « lien indisponible », jamais de lien cassé. N'envoie rien : Arthur clique et valide l'envoi lui-même.
  - `instruction_additionnelle` injectée dans le prompt de génération (prompt d'extraction durci pour ne PAS recopier son propre exemple). Hooks dans `whatsapp/routes.js` : nouvelle commande hors flux actif (ou remplace une retouche), retouche après un brouillon. Signature via `GET /me` (cache 1 h). Sans appel analysé : brouillon signalé « sans contexte ». Tests réels : `test-redaction-command.js` (`--resolve-only`), `test-redaction-nl.js`, `test-redaction-fauteuil.js` (multi-paliers), `test-redaction-retouche.js` (matching typo + retouche), `test-redaction-walink.js` (numéro + lien). Cas **multi-plans** (recap 2-3 offres) : le prompt impose une **montée en gamme** (`blocMontee`) — à chaque palier, seulement ce qu'on débloque en plus (cartes qui grimpent 65→115→235, campagnes 5→10 comme différenciateurs), notifs NON détaillées dans la comparaison, UN seul levier promo global. Note tokens : extraction 8b à `max_tokens 1000` ET génération à `max_tokens 1500` (au lieu de 8000) — **dérogation ASSUMÉE** à la règle « MAX_TOKENS ≥ 8000 » (qui vise l'analyse, gros JSON) : un brouillon fait ~300 tokens, réserver 8000 sature le quota tokens/min Groq (429 sur 70b, 413 sur 8b) dès qu'on enchaîne les générations. **Ne pas remettre 8000 ici.** `analyze.js` reste à 8000. Reste à faire (§8 étape 6) : envoi effectif (aujourd'hui Arthur clique le lien wa.me pré-rempli).

**Commission Arthur** : `GET /me` renvoie `commissionRate: 0.3` → **30 % actuellement actif** dans le système Snapss (et `userDiscountRate: 0`). C'est la valeur de référence vérifiable. Toute renégociation se discute contre ce fait (le système dit 30 %), pas contre du déclaratif. Détail one-shot / récurrent / clawback : à figer par écrit avec Henri si la structure évolue. **Ne pas coder de calculateur de commission** : le calcul est fait côté Snapss au `close`.

-----

## 11. TBD — en attente (ne pas construire dessus)

- **Structure de commission + propriété d'Immos** : à acter PAR ÉCRIT avec Henri avant toute écriture CRM en production, et surtout avant tout close via API (§10).
- **Heure de RDV** : le champ `rdvAt` **existe** et est désormais **partiellement peuplé** (5/51 `RDV_PRIS` le 2026-07-13, cf. §4) ; `sync.js` le mappe vers `rdv_datetime` (écriture si non-null). Pour les RDV sans `rdvAt`, l'extraction vocale reste la source. Reste à câbler côté Snapss pour les 100 % (§4). ⚠️ Comparer/afficher via `snapss/rdv-time.js` (deux formats : UTC-ISO et naïf Paris).
- **Cadre data/RGPD** : engagement écrit (données utilisées pour le closing Snapss uniquement).
- *Résolus depuis la doc API* : clé API (obtenue, à régénérer si exposée), `id` lead, source des codes promo (`promoType`), statuts machine, retention-bonus natif.

-----

## 11bis. Créneaux d'appel par métier (pour la priorisation §1bis)

**SOURCE UNIQUE : `src/data/snapss-catalog.js` → `creneauxAppel`** (numérique, minutes
depuis minuit, heure de Paris). Le trieur (`trieur.js`) ET l'assistant (`briefing.js`,
`assistant.js`) la lisent — aucune autre définition ailleurs. Keyée par `metier`
(valeurs réelles de l'API : restaurant, coiffeur, institut, tatoueur, coach, retail, autre).

|metier                     |Créneaux (stricts)      |
|---------------------------|------------------------|
|restaurant                 |10h–11h15 · 14h–18h     |
|coiffeur (barber)          |13h–14h · 18h30–20h     |
|institut                   |10h–11h30 · 18h–19h30   |
|retail                     |10h–11h45 · 14h30–16h   |
|tatoueur, coach, autre, null|appelable en journée (pas de fenêtre stricte)|

Hors fenêtre → le lead est **descendu** dans la file jusqu'à l'ouverture de sa fenêtre
(le trieur ne le supprime pas). `A_CLOSER` reste appelable à toute heure.

- **boulangerie** (10h–11h30 · 14h30–16h) : valeurs définies dans la source mais
  **INERTES** — aucun lead n'a `metier="boulangerie"` (ils sont classés `autre`/`restaurant`
  côté Snapss). S'activera automatiquement si Snapss expose ce métier.
- **garage** (18h–20h) : n'est pas une valeur `metier` (les leads garage/auto sont en
  `metier="autre"`/null). Détectés par le **nom d'entreprise** via `GARAGE_RE`
  (`garage|carrosserie|pneu|mécanique|auto[mobile]`) → créneau 18h–20h, appliqué par
  `creneauxPourLead(lead)`. Un vrai métier l'emporte toujours (jamais de faux positif sur
  un resto/commerce). Regex vérifiée : 20 garages matchés, 0 faux positif sur 554 leads.
- **boulangerie par NOM (2026-07-21 nuit)** : `BOULANGERIE_RE` (`boulang*|fournil|pain(s)`)
  sur les leads `metier` autre/null uniquement (un metier strict gagne, garage prioritaire
  sur nom ambigu). Validée : 38 matchs / 670 leads live, **0 faux positif applicable**.
  ⚠️ **AUCUNE fenêtre appliquée** (choix conscient : boulangerie reste « journée »,
  `CRENEAUX_APPEL.boulangerie` reste inerte) — usage = libellé carte tunnel
  (`metierAffiche` → « autre (boulangerie) » / « autre (garage) ») + filtre `go boulangerie`.
  `detecterMetierParNom(lead)` = source unique. Test : `node scripts/test-boulangerie.js`.
  Piste NON implémentée (risquée, à valider avec Arthur) : inférer resto/coiffeur/institut/
  retail par nom — transformerait des leads « toujours appelables » en leads à fenêtre.

-----

## 13. Multi-closer — isolation par clé API (IMPLÉMENTÉ, juillet 2026)

Plusieurs closers partagent l'agent, **chacun avec SA clé API partenaire Snapss** (chaque clé
ne voit que ses propres leads côté API). Objectif : quand un closer écrit, tout le pipeline
tourne sous SA clé → il voit SES leads, signe de SON nom, écrit au CRM sous SA clé.

**Mapping** : table `closers` (§6). `snapss/closers.js` → `resolveCloser(from)` : `msg.from`
(numéro WhatsApp) → `{ numero, apiKey, nom }`. Cache mémoire 5 min (résolutions OK uniquement,
un closer ajouté est reconnu à son prochain message). La clé API **n'est JAMAIS stockée en
session** : re-résolue depuis `from` à chaque message (confinée à la table + mémoire process).

**Politique STRICTE (Décision 3)** : numéro absent/inactif → refus (`UNKNOWN_MSG`, aucun lead,
aucune écriture). Table Supabase INJOIGNABLE → repli d'URGENCE sur la clé env `SNAPSS_CRM_API_KEY`
(bucket `'__env__'`), sinon refus. Seed manuel (jamais de clé en git).

**Caches PAR CLOSER (bucket = numéro, `'__env__'` en repli)** :
- `sync.js` : `liveIdsByBucket` / `liveAtByBucket` (Map) ; `syncLeads(closer)`, `getLiveSnapshot(bucket)`.
- `trieur.js` : `_cacheByCloser` (Map) + un timer de sync 20 min par closer ; `getFileAppels(closer, now)`,
  `refreshCache(closer)`, `cacheInfo(closer)`, `patchCacheLead(closer, id, patch)`.
- `client.js` : cache signature `getCloserName(apiKey)` **par clé**. `snapssGet/snapssWrite` acceptent `{ apiKey }`.

**FAIL-CLOSED (Décision 1, critique)** : `scopeToLive(rows, sync)` (briefing.js) renvoie `[]` si le
snapshot est vide — **jamais la table partagée**. Un closer dont la sync échoue voit RIEN, pas les
leads des autres. Idem `getFileAppels` sur un bucket sans cache → `[]`.

**Écritures sous la bonne clé** : `crm-sync` `writeStatut(id, statut, closer)` /
`syncConfirmedCall(callId, prospect, closer)` → `patchLeadStatus`/`postLeadNote(..., closer.apiKey)`.
`SNAPSS_CRM_WRITE_MODE` inchangé.

**Recherche scopée (fix fuite audit 13/07)** : `matching.matchProspect(analysis, closer)` et
`redaction-command.resolveLead(nom, ent, closer)` filtrent sur le snapshot du closer (résync auto
sous SA clé si vide puis retry).

**Points d'entrée qui résolvent le closer depuis `from`** : `tunnel.js` (go/boutons/vocal Répondu/recap),
`calls-handler.js` (CR générique + confirmation), `redaction-command.js` (recap/promo), `assistant.js`
(brief/stats/nouveaux/fiche/libre). Session **inchangée** : déjà isolée par `phone` (session-store).

**Sessions** : `tunnel_traites`/`tunnel_passes` etc. restent isolés par numéro (PK `phone`) — pas touché.

**Test** : `node scripts/test-multi-closer.js` — 3 closers mockés (clés + Supabase mockés), 26 assertions
(clé/nom, lecture, snapshot par bucket, fail-closed, trieur, signature, écritures, sessions).

> Code de Joachim touché au strict minimum : `assistant.js` (4 points : `getCloserNameSafe`, `resolveLibre`,
> `resolveSnapss`, `tryHandleSnapssMessage`) + `briefing.js` (2 points : `scopeToLive` fail-closed,
> `runSyncSafe(closer)`). `assistant.js` porte aussi un refactor « nom neutre » d'une session concurrente.

-----

## 14. Session autonome 2026-07-27 (Arthur absent) — 6 tâches, voir RAPPORT-2026-07-27-autonome.md

1. **Échéances relatives longues** (`echeance-notes.js`) : « dabns 1ans et demie » (cas réel
   Philamande), typos de « dans », nombres en lettres, « quelques mois » (=3), « l'année
   prochaine » (1er janv.), garde-fou futur 24→36 mois. Vérifié sur le lead réel → 2028-01-08, exclu du sprint.
2. **Appels hors ImmOS** (`sync.js`) : statut changé côté Snapss sans écriture ImmOS récente →
   `dernier_appel_at` = heure de sync (exclu du sprint le jour même). Zéro double écriture
   (les chemins ImmOS alignent local==CRM avant le cycle suivant) ; anti-course via cutoff 30 min.
3. **« NRP_1 avant NOUVEAU » : PAS un bug de tri** — prouvé sur les 746 leads réels à toutes les
   heures (0 cas). Rang 0.5 impossible pour un NRP_1, boost fenêtre uniquement à rang égal
   (invariant verrouillé par test). Percu probable : batch de sprint figé au « go » / tunnel_traites /
   ordre du PLAN matinal (NRP_1 > NOUVEAU voulu).
4. **Numéros belges** (`phone.js`) : national `04XXXXXXXX` (10 ch.) → `+32` (mobiles belges ;
   les mobiles FR sont 06/07). Relevé base : 59 leads belges mal préfixés `+334…` — s'auto-corrigent
   à chaque sync. Indicatif explicite (+33/0033) jamais réécrit.
5. **`rdv_datetime` écrit en base** : chemin CR déjà OK (applyLocalScheduling) ; chemin AGENT
   corrigé — `mettre_a_jour_crm` accepte `rdv_datetime` optionnel (RDV_PRIS + heure précise
   uniquement), `writeStatut(id, statut, closer, rdvDatetime)` écrit local + pousse `rdvAt` UTC au CRM.
6. **Agent** : outil `meteo` (open-meteo, défaut Paris, réponse 1 phrase) · règle 6 (conseil lead
   ancré sur la fiche, jamais générique) · règle 7 + garde `briefing_jour` (contrainte perso
   « j'ai cours à 15h » → pipeline_overview + plan composé) · **matching : lecture PAGINÉE**
   (`fetchProspectRows`) — le `.select()` nu plafonnait à 1000 lignes sur une table à 1480 →
   ~40 % des leads live invisibles, matching non-déterministe (cas réel « Artur de Food and Shop »,
   désormais unique). Variantes « Food **&** Shop »/« Food Shop » → chantier matching flou, non traité.

Tests : `test-echeance-notes` (+15 cas) · `test-sync-hors-immos` (14) · `test-fenetre-priorite`
(+2 invariants) · `test-phone` (+9) · `test-rdv-datetime-t5` (18) · `test-agent-meteo` (10).
Piège de test connu : `matchProspect(analysis, null)` avec closer **null** → bucket `null` ≠
`'__env__'` → snapshot vide → none (defaults JS ignorent null). En prod le closer a toujours un
numéro ; dans un script, passer `{}` plutôt que `null`.

-----

## 15. Session autonome 2026-07-27 (suite, soir) — matching flexible + désambiguïsation + bouton Lien

**Tâche 1 — matching flou (`snapss/match-text.js`, SOURCE UNIQUE).** `compareNames(saisie, nom)`
→ `exact | subset | fuzzy | superset | partial | null`. Normalisation agressive : minuscules,
accents, apostrophes/tirets/points → séparateurs, **& ≡ and ≡ et** (connecteurs supprimés comme
les mots vides le/la/les/de/du/des/l'/d'/chez), **ordre des mots LIBRE**. Typos : Levenshtein
**1 faute (mots ≤ 4 lettres) / 2 (au-delà)**, mots 1-2 lettres = égalité stricte. `fuzzy`/`partial`
= TOUJOURS « approximatif » → proposé, jamais silencieux. ⚠️ `fuzzy` (couverture complète avec
typo) PRIME sur `superset` (nom court ⊂ saisie) — sinon un lead « Club » vole « 3D Suana Club »
(cas réel de la mesure). Consommateurs : `matching.classerCandidats` (pur, exporté ; priorité
ent-exact > ent-subset > contact-exact > contact-subset > fuzzy > superset > partial ; drapeau
`approx` remonté par matchProspect → resolveLeadSouple mappe unique+approx → 'propose') et
`redaction-command.matchLevel` (exact | fuzzy). **Mesure réelle (20 recherches : exact, mots
inversés, typo, partiel) : 60 % avant → 100 % après** (`test-matching-flou --live`).
**Fix au passage : `resolveLead` lisait la table en `.select()` nu plafonné à 1000** (même bug
PostgREST que matching, §14.6) → lecture paginée `fetchProspectRows` ; « Food and shop » était
invisible du flux recap/promo.

**Tâche 1 — désambiguïsation (`snapss/disambiguation.js`).** Plusieurs candidats : **2-3 →
boutons WhatsApp** (`agdis_<rang>_<jeton>`, jeton = created_at base36 anti-bouton-périmé,
titres ≤ 20 car), **4+ → liste numérotée**. Le choix REPREND l'action en cours : CR vocal
(attente_confirmation_lead → rejoue `handleLeadConfirmation(n)`) · rédaction (attente_redaction
→ `handleRedactionReply(n)`) · outils agent (nouvel état **`agent_disambiguate`**, TTL 10 min :
fiche_lead → fiche directe ; mettre_a_jour_crm → proposition re-armée puis oui/non habituel ;
chercher_lead/conseil → `agent.resumeAgentWithFiche` relance l'agent avec la question d'origine
+ la fiche du lead choisi). Réponse texte pendant agent_disambiguate : numéro → reprise, « non »
→ annule, autre → question abandonnée et routing normal (même philosophie que agent_confirm_crm).
Hooks : routes.js (état avant l'agent), button-handlers (préfixe `agdis_`), calls-handler ×2 +
executerCrGenerique (`sendConfirmationLead` : boutons si 2-3), redaction-command (boutons si 2-3,
`agent_disambiguate` ajouté aux REMPLACABLES). Test : `node scripts/test-matching-flou.js [--live]`
(57 assertions). Tests réparés (cassés PRÉEXISTANTS depuis multi-closer 13/07, pas par cette
session) : `test-redaction-command` (sync d'amorçage du snapshot '__env__'), `test-redaction-preempt`
(seed `_setClosersForTest` + tolère la résolution exacte directe du nouveau matching).

**Tâche 2 — bouton « Lien » (liens Snapss à envoyer au prospect en ligne).**
- **Source unique `src/data/snapss-links.js`** (JAMAIS de lien en dur ailleurs) : 10 lignes en
  3 sections — Accès Lite préférentiel (essai 7j `snapss.io/fr/lite?offre`, direct `?direct`),
  7 liens Stripe (35/7j offerts/2 sem/59/107/199/599), code promo `SNAPSS100` (1 mois offert).
  ⚠️ Contraintes Meta des listes respectées À LA SOURCE : **10 lignes MAX au total (on est
  pile à 10 — ne pas ajouter sans retirer)**, titres ≤ 24 car, descriptions ≤ 72 car.
- **Sous-menu Autre du sprint : Passer / Perdu / 🔗 Lien** — « Retour » remplacé (quasi jamais
  utilisé, le message principal reste visible au-dessus) ; le handler `tunnel_retour_` reste
  actif pour les vieux messages. Clic Lien → message **liste interactive** (`sendListMessage`,
  nouveau sender dans whatsapp/client.js, interactive type "list" ≠ "button") — AUCUN effet sur
  le sprint (pas d'avancée, état intact, un « Répondu » armé reste armé), marche aussi sur un
  vieux message/hors sprint.
- **Sélection (list_reply ≠ button_reply, nouveau handler dans routes.js)** → le bot renvoie
  **UNIQUEMENT l'URL (ou le code) brute**, prête à copier-coller. `snapss/liens.js` : la liste,
  la commande texte « lien »/« liens » (routée AVANT le tunnel : marche pendant un sprint/attente
  de vocal), et un repli texte listant tout si l'envoi de liste échoue.
- **Agent** : bloc LIENS SNAPSS dans le prompt système (`blocLiens`) → « c'est quoi le lien
  essai 7j » / « lien pour 59€ » = réponse directe avec l'URL seule (vérifié en réel, aucun outil).
  ⚠️ La règle prompt seule ne suffisait PAS : le 70b partait sur `rediger_message` (type promo) —
  c'est la **description de l'outil** rediger_message qui porte l'exclusion (« PAS pour donner un
  lien/URL ») ; retenir : pour dérouter un tool-call fautif, durcir la DESCRIPTION de l'outil.
Tests : `node scripts/test-lien.js` (30 assertions) · `test-tunnel-autre.js` (38, sous-menu +
Lien + legacy Retour) · suites tunnel stop/gagne/noshow/frustrations re-passées.

## 16. Outil agent `mes_ventes` — facture / commissions (2026-07-31)

Nouvel **outil DONNÉES** de l'agent (`agent-tools.js`) : « liste mes ventes de juillet », « ma
facture du mois », « combien j'ai gagné cette semaine ». Renvoie du JSON à l'agent (non terminal,
l'agent formate). Args : `depuis` (AAAA-MM-JJ, requis), `jusqua` (défaut aujourd'hui),
`inclure_equipe` (bool). Prompt : ligne d'aiguillage + `AUJOURD'HUI` (jour de Paris) ajoutée dans
`agent-prompt.js` pour que « juillet » → `2026-07-01`.

**SOURCE = `GET /commissions`** (pas les leads GAGNE, pas le catalogue). Découverte ÉTAPE 1 :
- **Le MRR n'est NI en base NI déductible du segment.** `prospects.segment` = `Gratuit + carte` /
  `Abandon` / null (= CB ajoutée / abandon, PAS un prix). `deal.plan` = null. Le MRR réel n'existe
  que côté API : `GET /leads/:id` → `deal.mrr` (35/59/107…) et surtout `GET /commissions` →
  `baseAmount`.
- **Pas de date de signature en base** (`dernier_appel_at`/`updated_at`/`created_at` = horodatages
  locaux de sync). Côté API : `lead.convertedAt` et `commission.createdAt` (≈ close).
- **Pas de `closer_id`** ; les leads sont scopés par CLÉ API (chaque closer ne voit que ses leads).
- **`GET /commissions` fait déjà le calcul** (respecte CONTEXT §10 « ne pas coder de calculateur ») :
  une ligne/vente avec `baseAmount` (MRR), `rate`, `amount` (= commission, calculée par Snapss),
  `client.entreprise`, `createdAt`, `status` (PENDING/PAID). Relevé réel : deux bandes de `rate` —
  **vente directe ≈ 1,6x MRR** (1.36–1.6) et **override/indirect ≈ 0,2x MRR** (0.2–0.21). On **lit
  `amount`**, on ne recalcule pas (repli `base*rate`→`base*défaut` seulement si trou API, sinon
  « montant à vérifier » ; jamais un MRR inventé). Split perso/équipe par `rate` (seuil `RATE_DIRECT_MIN=1`).

**Agrégation ÉQUIPE multi-clés (2026-07-31 soir)** : la clé d'Arthur ne renvoie que SES commissions
(`affiliateId` = Arthur, aucun nom de closer). Pour la vue équipe, `mes_ventes` requête AUSSI la clé
de CHAQUE autre closer actif — table `closers` via `listActiveClosers()` (Clément/Mathieu/Arthur, clés
isolées jamais en dur). `ventes_equipe` = **deux sources fusionnées** : (1) les **overrides d'Arthur**
(sa clé, `rate` < 1) → montant **autoritaire** lu depuis `amount` ; (2) les **ventes DIRECTES des
coéquipiers** (leur clé, `rate` ≥ 1) → Arthur touche **0,2 × MRR** (calculé, car l'override
n'apparaît pas toujours sur sa clé), **nom du closer attaché**. **Dédup** par `saleKey` (= `client.leadId`,
id de lead GLOBAL vérifié partagé entre clés ; repli `clientId` puis entreprise+jour+MRR) : une vente
vue des deux côtés n'est comptée qu'une fois, l'override autoritaire prime et est enrichi du nom du
closer. `total_general` = perso + équipe. Le sélecteur du closer courant s'exclut par clé ET numéro
(robuste au repli env). Fetch équipe tolérant : une clé KO → `equipe_incomplet` (chiffres partiels),
jamais de crash. Sans `inclure_equipe` : comportement inchangé (clé d'Arthur seule).

**⚠️ Reste GAP API** : les overrides d'Arthur sur des ventes de sous-closers **hors table `closers`**
(ex. « Top auto ») restent `closer: null` (on ne sait pas qui a vendu). Idéal côté API : un champ
closer/sous-affilié sur `/commissions`.

**`mes_ventes` TERMINAL + `correction_facture` (2026-07-31, 3e passe)** : pour que le LLM ne touche
JAMAIS aux chiffres (il perdait des lignes / se trompait dans les totaux), `mes_ventes` **formate et
envoie lui-même** le message WhatsApp (`formatFacture`, 100 % JS) et retourne `terminal:true` — plus
de JSON au LLM. La facture (lignes perso + équipe, avec `taux` mémorisé par ligne) est stockée dans
`session.derniere_facture` (TTL 60 min). Nouvel outil **`correction_facture`** (terminal) : le closer
dit « ajoute X », « enlève Top Auto », « Fluffy Dream c'est x1.8 », « Oxygène c'est 59 pas 35 » → le
LLM ne fait qu'extraire les corrections (tableau `{action, entreprise, mrr?, taux?, date?, closer?,
section?}`), le CODE les applique sur la facture en session (`applyCorrections`), **recalcule tous les
totaux en JS** et renvoie la facture reformatée. Recalcul commission = `MRR × taux` (taux explicite >
mémorisé > dérivé `commission/MRR` > défaut). Matching des lignes tolérant : casse + **accents retirés**
(« Oxygène » ↔ « OXYGENE ») + sous-chaîne ; `supprimer` retire TOUS les matchs (Top Auto = 2 lignes),
`modifier` ambigu (>1 match) → demande de préciser. Pas de facture en session → message propre. Format
du message : en-tête `📊 Facture {mois} {année}`, sections *Ventes directes* / *Ventes équipe* (closer
par ligne), sous-totaux + *Total général*, tout calculé par `sumTotaux`. Erreur `mes_ventes` (depuis
invalide / API KO) reste NON terminale (pas de chiffres → l'agent relaie/reformule).

Validation croisée réelle : juillet perso = 12 ventes / **817,20 €** (inchangé avec/sans équipe) ;
avec équipe = **998,55 €** = 817,20 + 181,35 (overrides Top auto 124,95 + Clément 3×7 + Mathieu
21,4+7+7). Helpers purs exportés : `buildVentesReport`, `mesVentesData`, `formatFacture`,
`applyCorrections`, `sumTotaux`, `titreFacture`, `toFacture`. Test : `node scripts/test-mes-ventes.js`
(**79 assertions** : split, filtre jour-Paris aux frontières de mois, montant à vérifier, repli,
période vide, agrégation équipe + dédup autoritaire, équipe live Clément/Mathieu, **format terminal
déterministe + corrections ajouter/modifier/supprimer/multi + accents + sans-facture**, agent LLM
mes_ventes→correction). Non-régression `test-agent.js` 29/29.

## 12. Variables d'environnement

`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `GROQ_API_KEY`, `DEEPGRAM_API_KEY`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `JWT_SECRET`, `ADMIN_SECRET`, `APP_URL` *(+ `SNAPSS_CRM_API_KEY`, `SNAPSS_CRM_BASE_URL=https://cms-api.snapss.io/snapss-crm/api/partner/v1`)*

**Écriture CRM (garde-fou §5bis)** : `SNAPSS_CRM_WRITE_MODE` (`off` = simulation, défaut · `allowlist` · `on`) + `SNAPSS_CRM_WRITE_ALLOWLIST` (liste de `snapss_id` séparés par virgule, mode allowlist uniquement).

**Dialer Twilio (§5bis, optionnelles — les 5 `TWILIO_*` ensemble sinon fail fast)** : `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_NUMBER_FR`, `TWILIO_NUMBER_UK`, `TWILIO_CLOSER_NUMBER`, `TWILIO_WEBHOOK_BASE_URL` (défaut `APP_URL`), `DIALER_LLM` (`groq` par défaut).
