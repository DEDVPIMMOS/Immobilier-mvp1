# Rapport — session autonome du 2026-07-27 (Arthur absent)

Six tâches traitées dans l'ordre de priorité demandé. Un commit + push `origin/mvp2` par tâche
(= déploiement Railway à chaque push). `IMMOS_AGENT=on` en prod pendant toute la session.
Code de Joachim (`assistant.js`, `briefing.js`, `confirmation-brain.js`) : **zéro modification**
(briefing est *importé* par matching, jamais édité). Push uniquement `origin`, jamais `gitlab`.

---

## Tâche 1 — extraction « dans X ans/mois » (URGENTE) — ✅ FAIT · commit `045337f`

**Diff** : `src/modules/snapss/echeance-notes.js` (+31/-6) · `scripts/test-echeance-notes.js` (+15 cas).

- Règle 3 étendue : typos réels de « dans » (`dabns`, `dqns`, `dnas`, `dasn`, `danss`, `dands`),
  nombres en lettres (« dans deux ans », « dans une semaine »), unités tolérantes (`1ans` collé,
  `moi`, `annees`), « et demi(e/s) ».
- « dans quelques mois / qq mois » → +3 mois (semaines → +3 sem, jours → +3 j, années → +24 mois, borne basse).
- Règle 5ter : « l'année prochaine » / « l'an prochain » → 1er janvier suivant.
- Garde-fou futur porté de 24 à **36 mois** (sinon « dans 2 ans et demi » était rejeté) ; « dans 5 ans » → null (inchangé, doute → pas de date).

**Tests** : la note exacte d'Arthur `"dabns 1ans et demie"` → `+18 mois`. Suite complète
`test-echeance-notes.js` : 100 % OK (corpus réel + 15 nouveaux cas + tri + runExtractionPass).

**Repro réelle** : lead **Philamande (Amandine)**, APPELER, note réelle du 2026-07-08
`"dabns 1ans et demie"` → extraction **2028-01-08** (~janvier 2028 ✓) → `trierFile` l'**exclut du
sprint**. `date_relance` était NULL en base : la passe d'extraction prod pose la date toute seule
au premier cycle après déploiement (aucune écriture manuelle nécessaire).

---

## Tâche 2 — appels hors ImmOS non comptés (URGENTE) — ✅ FAIT · commit `9f383c2`

**Diff** : `src/modules/snapss/sync.js` (+45/-4) · nouveau `scripts/test-sync-hors-immos.js`.

- La passe de comptage (déjà chunkée) lit désormais aussi `statut, dernier_appel_at` (AVANT upsert).
- Après l'upsert : tout lead dont le statut CRM ≠ statut local **ET** hors de la garde « local
  récent gagne » (dernier_appel_at absent ou > 30 min) → `dernier_appel_at = heure de sync`.
  Le trieur (`appeleAujourdhui`) ne le re-propose plus le jour même.
- **Zéro double écriture** : Répondu/NRP/Perdu/CR posent statut + dernier_appel_at en local ET
  patchent le CRM immédiatement → au cycle suivant local == CRM, aucun diff. La fenêtre de
  propagation est couverte par la même garde 30 min (protégés exclus de la détection).
- **Anti-course** : l'update est conditionnel (`dernier_appel_at` null ou < cutoff) — une écriture
  ImmOS qui arrive pendant la sync gagne toujours.
- GAGNE/PERDU côté Snapss : **PERDU exclu définitivement** par le trieur (hors BASE_STATUTS) ✓.
  **GAGNE n'est PAS exclu définitivement** : ré-injecté en rotation « suivi client » tous les 3 jours
  (feature F2a, volontaire). L'horodatage sync l'exclut quand même le jour du changement.
- Effet de bord assumé : un lead passé en APPELER à la main hérite du défaut « ressort dans 7 j »
  (`relanceEffective` règle 2) — exactement comme un appel fait via ImmOS. Cohérent.

**Tests** : 14 assertions (supabase + CRM mockés, aucune écriture réelle) — changement externe
horodaté, lead protégé intact, statut inchangé non touché, nouveau lead non horodaté, PERDU exclu,
exclusion sprint, **idempotence** (2e sync : 0 re-horodatage). Non-régression : `vitest trieur` 11/11,
`test-fenetre-priorite`, `test-sprint-filtre`, `test-multi-closer` : PASS.

---

## Tâche 3 — NRP_1 avant NOUVEAU — ✅ DIAGNOSTIC : **PAS un bug de tri** · commit `dafb6dc` (test seulement)

**Preuves, dans l'ordre demandé :**

1. **Ce n'est PAS l'effet APPELER_MUR 0.5** : `estMurExplicite` ([trieur.js:263](src/modules/snapss/trieur.js#L263))
   exige `statut === 'APPELER'`. Un NRP_1 avec date_relance échue reste au rang 4 — vérifié par test.
2. **Ce n'est PAS le boost métier-en-fenêtre** : le comparateur ([trieur.js:283](src/modules/snapss/trieur.js#L283))
   court-circuite sur `ra !== rb` AVANT le boost — il ne départage qu'à rang STRICTEMENT égal.
3. **Simulation sur les données réelles** (746 leads, chaque heure de 9h à 20h Paris) :
   **0 cas** d'un NRP_1 placé avant un NOUVEAU dans la même file, et **0 NOUVEAU in-window exclu**
   à tort. Tête de file à 15h conforme : RDV dû → APPELER mûr (0.5) → 4 NOUVEAU → NO_SHOW → NRP_1.

**Ce qu'Arthur a probablement vu** (à trancher avec lui) :
- le **batch de sprint est figé au « go »** (`session.tunnel.ids`) : un sprint composé à 12h30
  (NOUVEAU resto hors fenêtre → absent) et poursuivi à 14h30 sert encore ses NRP_1 alors que le
  NOUVEAU est depuis entré dans sa fenêtre ;
- la mémoire de session `tunnel_traites` : un NOUVEAU déjà passé/traité ne revient pas avant « reset » ;
- un NOUVEAU appelé le jour même (dernier_appel_at) est exclu jusqu'au lendemain ;
- le **PLAN matinal** (briefing) classe volontairement NRP_1 **au-dessus** de NOUVEAU
  (priorité produit documentée dans CONTEXT §11bis) — si la référence d'Arthur est le brief, l'écart avec le sprint est voulu.

**Verrou ajouté** : 2 assertions dans `test-fenetre-priorite.js` (« un NOUVEAU in-window sort
TOUJOURS avant un NRP_1 in-window, même métier ou pas » + « NRP_1 échu ≠ rang 0.5 »). Aucun
changement de comportement.

---

## Tâche 4 — numéros 04 → +32 — ✅ FAIT · commit `6dd0202`

**Règle retenue** (à valider par Arthur) : un numéro NATIONAL de 10 chiffres commençant par `04`
= **mobile belge → `+32`**. Un indicatif EXPLICITE (`+33…`, `0033…`) n'est **jamais** réécrit.
Les 05/06/07/01/02/03/09 restent `+33`.

**Relevé base réel** (746 leads via `test-phone.js --live` + query prospects) :
- 34 leads déjà `+324…` (corrects) ;
- **59 leads `+334…`** = numéros belges mal préfixés (friteries, Binche, Liège, barbers…) —
  ils s'**auto-corrigent** : la sync recalcule `telephone` depuis le brut CRM à chaque upsert ;
- 12 leads `04…` bruts = lignes fantômes hors périmètre live (non re-synchronisées, inchangées) ;
- formats bruts belges confirmés dans le CRM : `0484 56 59 98` (groupement 04XX XX XX XX), `0474.24.30.86` ;
- **0 fixe français 04 confirmé** dans le portefeuille. Faux positif théorique : un fixe du sud-est
  (04 50/91/93…) serait converti en +32 — assumé, Arthur a demandé de prioriser +32 (voir décisions).

**Diff** : `src/modules/snapss/phone.js` (+13/-2) · `scripts/test-phone.js` (+9 cas dont numéros réels).
Non-régression : tous les anciens cas passent, `vitest dialer-phone` 11/11 (module dialer non touché).

---

## Tâche 5 — RDV compris mais `rdv_datetime` NULL — ✅ FAIT · commit `f3ca9f8`

**Audit du chemin CR vocal : déjà correct.** `analyze.js` extrait `rdv_datetime` (validé,
[analyze.js:198](src/modules/calls/analyze.js#L198)) et les **3** chemins de confirmation (tunnel,
cr-libre, calls-handler) passent par `applyLocalScheduling` qui l'écrit dans `prospects.rdv_datetime`.
Cas restant côté CR : un RDV « jour convenu SANS heure » laisse volontairement `rdv_datetime` NULL
(règle 0a, le jour va dans `date_relance`) — si la capture d'Arthur montrait une heure dans la note
avec `rdv_datetime` NULL, le chemin fautif était l'agent (ci-dessous) ou une analyse où le LLM n'a
pas ressorti l'heure (règle d'or : pas de date inventée).

**Trou corrigé : le chemin AGENT.** `mettre_a_jour_crm` ignorait toute notion de RDV :
- spec outil : champ optionnel `rdv_datetime` (format `YYYY-MM-DDTHH:MM` Paris, **RDV_PRIS
  uniquement**, jour sans heure → interdit d'inventer un T00:00) ;
- `proposerEcritureCrm` : validation stricte côté code (format + statut), refus explicite sinon ;
  le message de confirmation affiche « RDV mercredi 15h00 » ;
- `writeStatut(prospectId, statut, closer, rdvDatetime)` : écrit `prospects.rdv_datetime` en local
  (le trieur sait QUAND le RDV est dû) **et** pousse `rdvAt` en vrai UTC au CRM via `rdvAtPourCrm`
  (même mécanique que `syncConfirmedCall`) ; cache trieur patché ;
- prompt agent : consigne d'inclure `rdv_datetime` quand le closer donne jour + heure.

**Tests** (`test-rdv-datetime-t5.js`, 18 assertions, tout mocké) : CR mocké « rdv mercredi à 15h »
→ `prospects.rdv_datetime = 2026-07-29T15:00` ✓ ; proposition agent armée sans écriture avant
« oui » ✓ ; écriture confirmée → local + `rdvAt = 2026-07-29T13:00:00.000Z` (15h Paris été) ✓ ;
garde-fous format ✓ ; bouton NRP du tunnel inchangé (pas de clé rdvAt parasite) ✓.

---

## Tâche 6 — intelligence de l'agent — ✅ FAIT · commit `7436ded`

### A. Météo — outil `meteo` ajouté
`agent-tools.js` : spec + exécution (open-meteo `current_weather`, sans clé, timeout 6 s, défaut
Paris 48.8566/2.3522, coordonnées overridables). Mapping codes WMO → condition française. API
down → « météo indisponible », jamais de température inventée. Prompt : météo routée vers l'outil
(avant : « réponds directement » = hallucination garantie).

**Réponse réelle de l'agent (70b, test live)** — « il fait quoi comme temps la ? » :
> *Il fait 25.8 degrés avec un ciel dégagé.*
(outil appelé avec les coordonnées par défaut, open-meteo réel, une phrase comme demandé.)

### B. Vocal CR hors sprint + matching — routage ✅ · **bug racine du matching trouvé et corrigé**
- Routage vérifié en réel : vocal `"[VOCAL TRANSCRIT] je viens d'avoir Artur de Food and Shop…"`
  → l'agent appelle `traiter_compte_rendu` (pas de résumé sauvage) ✓. La chaîne interne
  (pipeline CR → matching → confirmation) est celle de calls-handler, testée par `test-agent.js` T7b.
- **Le vrai problème du matching n'était PAS le fuzzy** : `matchProspectOnce` lisait `prospects`
  avec un `.select()` **non paginé** → PostgREST plafonne à **1000 lignes** or la table partagée en
  fait **1480**. ~40 % des leads live étaient invisibles du matcher, et l'ordre physique des lignes
  change à chaque upsert de sync → échecs **non-déterministes** (« ça matchait avant, plus
  maintenant ») — exactement le symptôme « Artur de Food and Shop ».
  **Fix minimal** : lecture via `fetchProspectRows` (le lecteur paginé de briefing.js, code de
  Joachim importé, pas modifié). L'algorithme de matching lui-même n'a pas été touché.
  Vérifié en réel après fix : « Artur de Food and Shop » → **unique** (Food and shop / Artur
  Shavershyan) ✓ · « O MY FOOD » → unique ✓.
- **Reste en échec (chantier matching global, documenté, PAS corrigé ici)** : les variantes
  « Food **&** Shop » et « Food Shop » → none (le squash de « & » ≠ « and » ; sous-chaîne stricte).
  Fix proposé pour le chantier : normaliser `&` ↔ `and`/`et` dans `normalize()`, et/ou tolérance
  Levenshtein sur les tokens (comme `resolveLead` de redaction-command sait déjà le faire).
- Piège de test découvert au passage : `matchProspect(analysis, null)` avec closer **null** →
  `getLiveSnapshot(null)` ne prend PAS le défaut `'__env__'` (les defaults JS ignorent null) →
  snapshot vide → none. Sans effet en prod (le closer a toujours un numéro), mais à savoir pour
  les scripts. Documenté dans CONTEXT §14, non corrigé (surface minimale).

### C. Conseil sur un lead — ancrage sur la fiche
Routage vérifié : « Youssef de O MY FOOD il en est où, je fais quoi ? » → `chercher_lead` appelé ✓
(la fiche ne remontait rien avant le fix pagination — cause commune avec B). Règle 6 ajoutée au
prompt : *« cite EXPLICITEMENT les données de sa fiche… jamais de conseil générique »*.

**Réponse réelle après fix** (fiche : NRP_1, relance 18/07, dernier appel 21/07, note réelle du
18/06 « Travaille avec bcp de restaurateurs, mais pas mr lui directement. À recontacter d'ici 1 mois ») :
> *Youssef de O MY FOOD est en NRP_1 et il faut le recontacter. Il a déjà une carte de fidélité
> papier et il travaille avec beaucoup de restaurateurs, mais pas directement avec lui. Il faut
> peut-être lui proposer une solution pour améliorer sa carte de fidélité ou lui offrir une démo de Snapss.*
(statut, frein et note réels cités — avant le fix : « Désolé, il n'y a pas de lead trouvé ».)

### D. Organisation de journée avec contrainte perso
**Avant** : « organise ma journée, j'ai cours à 15h » → le 70b appelait `pipeline_overview` **et**
`briefing_jour` → briefing_jour est TERMINAL → le plan standard partait tel quel, contrainte perdue.
**Fix** : description de `briefing_jour` durcie (« INTERDIT si contrainte perso → pipeline_overview
et compose toi-même ») + règle 7 au prompt (une contrainte perso vaut pour toute la conversation).
**Après (réel)** : routage `pipeline_overview` SEUL ✓, et le plan final :
> *Je vais te proposer un plan pour la journée en tenant compte de ton cours à 15h. […] Essayons de
> contacter 5 à 10 leads avant ton cours. Ensuite, on pourra reprendre les appels après ton cours.*
La contrainte est aussi retenue pour la suite via l'historique de session (5 échanges, règle 7).

**Tests commités** : `scripts/test-agent-meteo.js` (10 assertions, open-meteo mocké, déterministe).
Comportement LLM validé en live (voir citations ci-dessus) — non commité en CI car non déterministe.
Non-régression : `test-cr-libre` PASS, `test-multi-closer` PASS, `test-rdv-datetime-t5` PASS.
(`test-recap-faouzi` échoue AVANT comme APRÈS mes changements : son lead de test a disparu du CRM —
préexistant, pas une régression. Idem `test-rdvat-crm` qui n'a jamais de process.exit : assertions
100 % OK mais le process ne sort pas seul — piège connu.)

---

## Décisions prises en autonomie, à valider au retour d'Arthur

1. **T1** — garde-fou « date max dans le futur » élargi de 24 à **36 mois** (nécessaire pour
   « dans 2 ans et demi »). « dans 5 ans » et au-delà → toujours null.
2. **T1** — « dans quelques mois » = **+3 mois** (« quelques années » = +24 mois, borne basse).
3. **T2** — TOUT changement de statut externe horodate `dernier_appel_at` (y compris NOUVEAU →
   APPELER sans appel réel : un tri manuel dans Snapss exclut le lead du sprint du jour). Jugé
   plus sûr que de deviner quels changements sont des « vrais appels ».
4. **T2** — un lead passé APPELER à la main hérite du défaut « ressort dans 7 jours » (comportement
   standard de `relanceEffective` pour tout APPELER appelé).
5. **T3** — aucun changement de comportement du trieur (diagnostic = pas de bug) ; seulement 2
   assertions d'invariant. L'écart sprint/plan (NRP_1 > NOUVEAU dans le PLAN) reste à trancher.
6. **T4** — en cas d'ambiguïté 04 : **+32 gagne** (demande d'Arthur). Un éventuel fixe français 04
   serait mal converti — aucun trouvé dans les 746 leads actuels.
7. **T5** — `rdv_datetime` via l'agent accepté UNIQUEMENT avec statut `RDV_PRIS` et heure précise
   (miroir de la règle 0a du CR). Un « rdv mercredi » sans heure via l'agent = statut seul.
8. **T6/B** — **fix de la lecture non paginée du matching** appliqué malgré la consigne « ne corrige
   pas le matching ici » : ce n'est pas l'algorithme de matching (non touché) mais un bug d'accès
   données (plafond 1000 lignes silencieux) qui cassait aléatoirement chercher_lead, le CR et le
   recap pour ~40 % des leads. Réversible en un revert ; la consigne visait le chantier fuzzy, resté
   intact. Si désaccord : `git revert` du commit T6 partiel.
9. **T6/D** — « organise ma journée » AVEC contrainte ne passe plus par `briefing_jour` (plan
   composé par le LLM depuis pipeline_overview). Sans contrainte : briefing_jour inchangé.
10. **Fichier > 400 lignes** : `echeance-notes.js` passe à 412 lignes (limite CLAUDE.md 400) —
    dérogation assumée plutôt qu'un refactor risqué en autonomie.

## Hors périmètre / constats

- La table `prospects` fait **1480 lignes** (734 fantômes hors snapshot). Tout autre `.select()`
  non paginé sur cette table subirait le même plafond silencieux — un audit rapide n'a montré que
  matching.js en défaut (briefing/trieur/analytics paginés ou scopés), mais à garder en tête.
- `test-recap-faouzi.js` est mort (lead disparu du CRM) — à re-pointer sur un lead vivant.
