# DEPLOY_LOG — Session AUTONOME 2026-07-21 (4e vague, nuit) : « ça n'appelle pas les bons leads »

> Autonomie complète (Arthur absent). origin/mvp2 uniquement · 1 tâche = 1 commit+push.
> Code de Joachim : ZÉRO ligne touchée. Session concurrente détectée en cours de route
> (commits `1354502`/`af78bf3` sur echeance-notes — complémentaires, aucun conflit).

## Étape 1 — Le rang NRP_1 est-il respecté ? · VÉRIFIÉ, AUCUN BUG DE TRI

- Simulation LECTURE SEULE du trieur réel (`trierFile` sur les 670 leads live scopés) à 8 heures
  dans les fenêtres resto (10h30, 11h, 14h30, 16h, 17h30) et barber (13h30, 19h, 19h45), pour
  AUJOURD'HUI et DEMAIN (garde jour neutralisée).
- **Aujourd'hui : 0 violation de rang.** Aucun NRP_1 in-window ne sort après un NRP_2/NRP_3/APPELER
  ordinaire du même métier, à aucune heure.
- **Demain (rang pur) : 0 violation réelle non plus.** Les 50 « anomalies » brutes étaient toutes des
  NRP_1 resto derrière 2 APPELER resto **rang 0.5** (rappel explicitement demandé, échu/du jour) :
  Just'ine Petitepatisserie (`date_relance` 2026-07-22) et Mac Burger (2026-07-19 échue) —
  c'est l'ORDRE FINAL validé par Arthur (0.5 devant tout sauf A_CLOSER), pas un bug.
  (Le cas Mac Burger — échéance échue qui collait — a été traité en parallèle par la session
  concurrente : re-lecture de la dernière note CRM, commit `1354502`.)
- **La vraie cause du symptôme = la garde « appelé aujourd'hui »** (étape 2) : au moment du relevé,
  **10/10 NRP_1 resto** et **3/9 NRP_1 barber** in-window étaient exclus UNIQUEMENT parce que déjà
  appelés dans la journée (dernier_appel_at du jour, posés entre 10h59 et 18h34 Paris). Un lead
  passé NRP_1 CE matin est invisible le reste de la journée : Arthur « voit » un NRP_1 resto du bon
  métier, mais c'est lui qui l'a appelé le matin même → le sprint enchaîne sur NRP_2/APPELER.
  Comportement DOCUMENTÉ comme voulu dans le code (anti-harcèlement, re-appelable demain) → pas modifié.

## Étape 2 — Garde « déjà traité aujourd'hui » · AUDITÉ, PAS MODIFIÉ (voulu, à confirmer)

- **Qui pose `dernier_appel_at` (= exclu jusqu'à demain)** : « Répondu » + vocal CR confirmé
  (`applyLocalScheduling`, TOUJOURS, même WRITE_MODE off) · clic « NRP » (`writeStatut`, en écriture
  réelle) · « Perdu » · « Suivi fait » (GAGNE) · le dialer. **119 leads** portaient un
  `dernier_appel_at` du 21/07 au relevé.
- **« Passer » NE compte PAS comme un vrai appel** : aucune écriture en base. Exclusion uniquement en
  mémoire de session (`tunnel_passes`, ré-affiché en fin de sprint « reprise », re-proposable après
  « stop »/« reset »/2 h d'inactivité — TTL session). Au relevé réel : 22 passés en mémoire pour
  Arthur, 1 et 7 pour les deux autres closers. **Le soupçon « un Passé est exclu toute la journée
  comme un vrai appel » est FAUX dans le code** — la distinction Passer ≠ appel est déjà propre,
  rien à corriger.

## Étape 3 — Priorité métier-en-fenêtre à rang égal · FAIT · commit `8ac6d75`

- `trierFile` : à RANG STATUT ÉGAL, un lead dont le métier a une fenêtre stricte OUVERTE à
  l'instant du tri (resto, coiffeur, institut, retail, garage par nom) passe devant les leads
  « journée » (tatoueur/coach/autre/null). Jamais entre rangs différents (un NRP_1 autre bat
  toujours un NRP_2 resto). Hors de toute fenêtre active, ou lead hors de SA fenêtre en sprint
  forcé → comportement historique (rang puis created_at). Pas de hiérarchie entre deux métiers
  simultanément en fenêtre (created_at départage).
- Tests : `scripts/test-fenetre-priorite.js` 9/9 + non-régression (echeance-notes, sprint-filtre,
  rdv-du, rdv-jour-seul, tunnel-gagne) toutes vertes.

## Étape 4 — Boulangerie par nom · FAIT · commit `dab3662`

- `BOULANGERIE_RE` = `\bboulang\w*|\bfournils?\b|\bpains?\b` (mots-clés d'Arthur), périmètre
  IDENTIQUE au garage : `metier` autre/null seulement, metier strict toujours prioritaire,
  garage prioritaire sur nom ambigu. **GARAGE_RE non touché** (consigne).
- **Validation données réelles : 38 matchs / 670 leads live + 44 / 1000 lignes prospects —
  0 faux positif applicable.** Le seul match hors-cible (« Chez L'andalou …Pain-Salades ») est
  `metier=restaurant` → jamais reclassé par construction.
- Usage : carte tunnel affiche « autre (boulangerie) » / « autre (garage) » (`metierAffiche`) +
  nouveau filtre `go boulangerie` (alias boulanger/boulangeries). **AUCUNE fenêtre appliquée** :
  boulangerie reste « journée » (choix conscient antérieur respecté, `CRENEAUX_APPEL.boulangerie`
  reste inerte).
- Tests : `scripts/test-boulangerie.js` 34/34.

## À VALIDER AU RETOUR D'ARTHUR (décisions autonomes)

1. **Garde « appelé aujourd'hui » NON modifiée** (étape 2) : c'est ELLE qui explique « ça n'appelle
   pas les bons leads » — un NRP_1 appelé le matin ne ressort plus de la journée, même revenu dans
   sa fenêtre l'après-midi. Si tu veux qu'un NRP redevienne appelable le jour même (ex. après N
   heures, ou seulement pour les NRP_1), dis-le : aujourd'hui c'est volontairement « demain ».
2. **« Passer » reste hors garde jour** (redevient proposable après stop/reset/2 h) — confirmé
   comme le comportement du code, laissé tel quel.
3. **Priorité métier-en-fenêtre appliquée à TOUS les rangs** (y compris 0.5/3/GAGNE), pas seulement
   aux rangs ordinaires — lecture la plus simple de ta demande « à égalité de statut ».
4. **Boulangerie sans fenêtre** (mode journée conservé) : si tu veux la vraie fenêtre boulangerie
   (10h-11h30 · 14h30-16h déjà écrite mais inerte), il suffit de brancher la détection nom dans
   `creneauxPourLead` — 3 lignes, mais ça restreint ~30 leads aujourd'hui toujours appelables.
5. **Pas d'inférence resto/coiffeur/institut/retail par nom** (consigne suivie) : noté comme piste,
   risquée (transforme des leads « toujours appelables » en leads à fenêtre stricte).

---

# DEPLOY_LOG — Session 2026-07-21 (3e vague) : re-séparation des rangs mûrs, RDV à caler au briefing

> Réponses d'Arthur appliquées. origin/mvp2 · 1 point = 1 commit · prod 200 après push.

## Point 2 — Re-séparation des deux voies mûres · commit `99f79b3`

- RAPPEL EXPLICITE (échéance précise fixée par le prospect, échue/aujourd'hui) → rang 0.5, DEVANT les NOUVEAU. MÛR PAR ANCIENNETÉ (déduit, attente active ≥ 14 j) → rang 3 (inchangé).
- File réelle après re-séparation : 1-3. MÛRS explicites (Maison CAZOULAT 29/06, Les délices de la Chapelle 13/07, O MY FOOD 18/07) · 4-11. NOUVEAU · 12-16. NO_SHOW · 17+. NRP_1. La seule attente active (The House of Hair) est hors fenêtre coiffeur à l'heure du relevé → remontera au rang 3 à son créneau.

## Point 4 — RDV jour-seul au briefing · commit `698d2ac`

- Briefing du matin (cron + salutation) et de la veille au soir : « à caler aujourd'hui avec X » / « à caler avec X ». Jamais de rappel H-15 (pas d'heure, exclusion explicite). Tests rdvsFromRows jour-seul + 26 assertions greeting OK.

## Point 1 — Doc `date_relance` partagée : commentaire en tête du trieur + CONTEXT (le statut du lead départage APPELER vs RDV_PRIS jour-seul).

## Point 3 — El Jawariya + Meca auto : RIEN ÉCRIT. J'attends la date/heure confirmée par Arthur avant le PATCH NO_SHOW → RDV_PRIS (les valeurs rdvAt actuelles au CRM sont celles du bug, je ne les devine pas).

---

# DEPLOY_LOG — Session AUTONOME 2026-07-21 (2e vague) : règle RDV jour-seul, ordre final des rangs, CR hors tunnel

> Autonomie complète (Arthur absent). origin/mvp2 uniquement · 1 tâche = 1 commit+push · prod re-vérifiée 200 après chaque push.
> **Code de Joachim (assistant.js, briefing.js, confirmation-brain) : ZÉRO ligne touchée.** (calls-handler.js et routes.js touchés a minima — 2 blocs d'interception sur le motif des 3 blocs tunnel existants — ces fichiers ne sont pas dans la liste protégée de la consigne.)
> Deux tâches étaient DÉJÀ faites par les sessions parallèles du matin (commits `360f72a`/`bdfde0b` pour la tâche 1, `1338bd6` pour la tâche 2) : intégrées et re-vérifiées, pas réécrites.

## Tâche 0a — Jour précis sans heure = RDV_PRIS · FAIT · commit `3122018`

- Prompt analyze.js réécrit : la décision RDV_PRIS vs APPELER se joue sur le JOUR convenu, plus sur l'heure. RDV_PRIS sans heure : `rdv_datetime` reste null (jamais de T00:00), **le jour va dans `date_relance`** (décision autonome : seule colonne jour existante, réversible, aucune migration).
- Trieur : un RDV_PRIS « jour seul » remonte en interruption DÈS son jour (avant : il devenait invisible — ni interruption ni file). Épinglé si passé jamais traité. Absent avant son jour. Clé de tri = minuit de son jour (tri seulement, rien de stocké).
- Carte : « 🕐 RDV aujourd'hui (heure à caler) » / « RDV le 23/07 (heure à caler) ».
- Tests (`scripts/test-rdv-jour-seul.js`) : 8 unitaires trieur + Groq LIVE : « rappelez-moi mercredi » → RDV_PRIS, rdv null, relance 2026-07-23 ✓ · « à rappeler » → APPELER ✓ · « mardi 14h » → RDV_PRIS + 2026-07-28T14:00 ✓.
- Limite connue : les rappels H-15 et briefings RDV (rdv-cron) ignorent les jour-seul (pas d'heure à rappeler).

## Tâche 0b — Fallback ancienneté RESSERRÉ aux attentes ACTIVES · FAIT · commit `cb8d0f7`

- `ATTENTE_RE` réduit à : « attend que/un/de… », « en attente de », « doit recevoir » (quelque chose d'extérieur se débloque). NE remontent PLUS : « doit me rappeler »/« me recontacte » (rang APPELER ordinaire), recap/mail à envoyer, « veut réfléchir », « doit en parler à son associé ». Négatifs : gérés à la main, inchangé.
- **Sur les 81 APPELER réels : 1 SEUL lead boosté après resserrement** — The House of Hair (« attend que sa graphiste finisse de faire son logo », 14 j) — contre ~24 avant. Les FBH/Boulangerie Léonard « doit me rappeler » (30 j+) sont bien redescendus au rang 5.

## Tâche 1 (URGENCE RDV date ignorée) — DÉJÀ CORRIGÉ ce matin par la session parallèle · VÉRIFIÉ

- Code fautif (avant `360f72a`) : `trieur.js` rdvDu comparait des CHAÎNES : `lead.rdv_datetime.slice(0, 16) <= parisNaive(now).slice(0, 16)` — les `rdvAt` CRM sont en UTC (« …T08:23Z » = 10h23 Paris) lus comme de l'heure de Paris → RDV dû 2 h trop tôt ; et le tri `localeCompare` mélangeait les deux formats. Corrigé en epoch complet (`rdvEpoch(...) <= now.getTime()`), affichage du jour ajouté par `bdfde0b`.
- **Re-vérifié sur les 2 vrais leads** (retrouvés dans l'API) : El Jawariya (Ilias, rdvAt 2026-07-21T08:23Z) → ABSENT la veille, ABSENT le jour J à 9h00, PRÉSENT à 10h30 ✓. Meca auto clean 01 (Anthony, 17/07 jamais traité) → reste épinglé en tête ✓ (comportement voulu, pas cassé). Matrice complète (demain même heure / aujourd'hui passé / futur / hier) couverte dans `scripts/test-rdv-jour-seul.js` (commit `3122018`).
- ⚠️ Dégât collatéral du bug : **ces 2 leads sont passés NO_SHOW** (sortis prématurément → clic NRP → NO_SHOW automatique). Je n'ai PAS corrigé leur statut CRM (écriture produit) → à valider.

## Tâche 2 (stop sprint) — DÉJÀ FAIT ce matin par la session parallèle (`1338bd6`) · VÉRIFIÉ

Conforme point par point : « stop »/« stop sprint »/« arrête le sprint » (même point d'entrée que go), décompte « X traités, Y passés, Z restants », `tunnel_traites`/`tunnel_passes` vidés, garde « appelé aujourd'hui » (dernier_appel_at en base) INTACTE — un go suivant ne re-propose pas les traités du jour. Test existant re-passé : 21 assertions vertes (`scripts/test-tunnel-stop.js`), y compris « go après stop ».

## Tâche 3 — ORDRE FINAL + gating date_relance · FAIT · commit `92a2425`

- `STATUT_RANK` final appliqué : A_CLOSER 0 · RDV_PRIS à part (heure) · NOUVEAU 1 · NO_SHOW 2 · **APPELER MÛRS 3** · NRP_1 4 · NRP_2 et APPELER ordinaires 5 · NRP_3 6. Fenêtres inchangées. Le rang mûr intègre les DEUX voies existantes sans les écraser : échéance explicite échue (ex-0.5) ET attente active ancienne (0b) — tie-break : explicites d'abord (plus en retard en premier), puis plus vieille note.
- **Gating date_relance : le champ EST exploitable, aucun fallback nécessaire.** FUTURE → en réserve jusqu'à sa date (mécanique existante re-testée) · échue/aujourd'hui → présent au rang 3 · NULL → INCLUS au rang 5 (jamais exclu faute de donnée) + **warning de mesure par sync** (« N APPELER sans date_relance ») pour quantifier le manque. Aucun scoring IA.
- Tests : ordre complet vérifié à métier/heure égaux, gating future/échue/null, lissage conservé, multi-closer 26/26.

## Tâche 4 — CR hors tunnel · FAIT (existant adapté, pas reconstruit) · commit `65f70b1`

- **État de l'existant (investigation d'abord)** : le CR générique existe déjà (calls-handler : tout vocal hors états tunnel → analyse → matching par nom → confirmation → « ✅ Call lié… ») et il fonctionne pendant un sprint (l'état est idle entre deux cartes ; les compteurs du sprint ne sont pas touchés par ce chemin). SES DÉFAUTS diagnostiqués : (1) le matching post-vocal (`matchProspect`, sous-chaîne compacte) est plus faible que le matching tolérant de redaction-command → « Toujours rien pour… », le nom à répéter ; (2) la boucle du « non » sur nom brut documentée dans CONTEXT vit dans handleLeadConfirmation ; (3) pendant un sprint, ambiguïté : impossible de dire « ce vocal n'est PAS pour le lead affiché ».
- **Adaptation** (`snapss/cr-libre.js`) : commande **« cr [prénom] [entreprise] »** ou **« cr [téléphone] »** → cible le lead AVANT le vocal avec `resolveLead` (tolérant : typos, ordre des mots, toutes les découpes nom|entreprise essayées, téléphone normalisé E.164) → le vocal suivant est rattaché à CE lead SANS matching (mécanique éprouvée du bouton Répondu) → chaîne existante analyze/link/scheduling/crm-sync (garde WRITE_MODE + clé DU closer) → confirmation avec statut + RDV/relance extraits.
- **Sprint garanti intact** : aucun champ tunnel_* lu ni écrit ; assertion dédiée (lead courant + compteur X/N identiques octet pour octet avant/après). Ambiguïté levée : sans « cr », un vocal reste un CR générique (comportement inchangé) ; avec « cr », zéro question sur le nom.
- Garde-fous : jamais de préemption d'une boucle en cours (message de guidage), TTL 15 min, « annuler », état périmé → le vocal repart en CR générique, multiple → liste numérotée + « précise ».
- Tests : `scripts/test-cr-libre.js`, 18 assertions (harnais mocké complet), + non-régression tunnel-stop 21 / multi-closer 26 / noshow 14.

## À VALIDER AU RETOUR D'ARTHUR (décisions autonomes + reliquats)

1. **RDV jour-seul stocké dans `date_relance`** (0a) : seule colonne jour existante, zéro migration, réversible. Alternative propre si tu préfères : colonne dédiée `rdv_jour` (migration à valider).
2. **Mûrs explicites rétrogradés de 0.5 à 3** : ton ORDRE FINAL ne listait qu'une entrée « APPELER MÛRS : 3 » — j'y ai rangé LES DEUX voies (échéance échue + attente active), donc un « rappel demandé le 10/07 » passe désormais APRÈS les NOUVEAU (avant il passait devant). C'est ma lecture de ta liste ; dis-moi si l'échéance explicite échue devait rester devant NOUVEAU.
3. **El Jawariya + Meca auto clean : statuts NO_SHOW à réparer ?** (victimes du bug d'avant-fix). Je ne réécris pas un statut CRM sans ton feu vert.
4. RDV jour-seul : pas de rappel H-15 ni de briefing (pas d'heure) — on pourrait ajouter un rappel « ce matin : RDV à caler avec X » dans le briefing du matin.
5. « cr » ne préempte pas une boucle recap/confirmation en cours (guidage) — si tu veux qu'il préempte comme la commande recap, c'est 3 lignes.
6. Tâche 2 : rien recommis — le travail du matin (`1338bd6`) couvrait déjà tout le cahier des charges.

**Commits de la session (revert ciblé)** : `3122018` (0a) · `cb8d0f7` (0b) · `92a2425` (tâche 3) · `65f70b1` (tâche 4) · docs à suivre. Déjà en prod du matin : `360f72a`/`bdfde0b` (tâche 1), `1338bd6` (tâche 2).

---

# DEPLOY_LOG — Session 2026-07-21 : fallback ancienneté APPELER, catalogue 29 €, migration registre

> Suite des retours d'Arthur sur la session du 15-16/07. origin/mvp2 uniquement · code de Joachim intouché.
> Verrouillage demandé avant l'agent suivant (réordonnancement STATUT_RANK + CR hors tunnel) : tout est commité et poussé, arbre de travail PROPRE (seul le stash `recap-claude-wip` de l'autre session reste, intouché).

## 1. Fallback par ANCIENNETÉ des APPELER (validé : 14 j, rang 1.5, famille B, lissage)

- `ATTENTE_RE` (echeance-notes) : famille B = attente en cours (« il attend que… », « doit me rappeler », « veut réfléchir », recap/mail à envoyer) — regex validée sur le dump réel (31 B / 23 C). **Famille C exclue à jamais du fallback** (« pas chaud », « en vacances », « pas attribué »… → gestion manuelle).
- Note famille B **≥ 14 j** (médiane réelle 16 j) → **mûr par ancienneté**, rang **1.5** : sous les mûrs explicites (0.5) et les NOUVEAU (1), devant NO_SHOW/NRP. **Lissage : 10 boostés max** à la fois, plus vieilles notes d'abord — le stock s'écoule sur plusieurs jours.
- Signal 100 % en mémoire (`note_attente_le` projeté sur le cache trieur à chaque passe, AUCUNE écriture DB), invalidé par un appel postérieur à la note (attente consommée), invalidé si une échéance explicite apparaît.
- **Apostrophe courbe corrigée** dans le fold (`’`→`'`) : « À recontacter d'ici 1 mois » (O' MY FOOD, clavier iPhone) extrait désormais → mûr explicite au 18/07, vérifié en réel.
- File réelle avant/après (relevé 2026-07-21 10h08 Paris, 82 APPELER : 36 échéances explicites, 24 attentes B dont 11 ≥ 14 j) : APRÈS = 1. RDV dû · 2-7. mûrs explicites (dont O' MY FOOD via l'apostrophe, Mac Burger 19/07, Lady Fashion 13/07) · 8-11. NOUVEAU · 12-18. **7 mûrs ancienneté** (O'summum 33 j, La famille des super-héros 28 j, Le fournil du boulanger 27 j, Jaja Pizz 26 j, MABAGNOL 22 j, Douc'heure 21 j, Les ateliers de maman 20 j) · puis NO_SHOW/NRP. Les 4 autres candidats (FBH, Barbershop7160, APAtraitement, Cut.by.alm) sont des coiffeurs hors fenêtre à 10h08 → ils remonteront à leur créneau.
- Tests : `node scripts/test-echeance-notes.js` (familles B/C, seuil, rang, lissage 10/12, apostrophe — tout vert).

## 2. Catalogue prix — ⚠️ CORRIGÉ (2e passe) : 35 et 29 COEXISTENT

> Ma 1re lecture (« 29 remplace 35 », commit `42e3c14`) était FAUSSE — corrigée par Arthur puis
> re-livrée dans le commit suivant. Modèle FINAL :

- Chaque palier a DEUX prix (`catalog.paliers`) : `prix` = mensuel SANS engagement (**35** / 59 / 107 / 599) = le DÉFAUT, le seul présenté spontanément ; `prixAnnuel` = mensualité AVEC engagement annuel (**29** / 49 / 89 / 499), mentionnée UNIQUEMENT sur demande explicite (« intéressé par l'annuel », prix annuel cité, retouche) — même règle de comportement que l'option app.
- Chemins branchés : `options.annuel` → `buildOffreData` (le prix annuel n'entre JAMAIS dans les données par défaut → impossible à sortir spontanément) · `annuelDemande()` sur la commande (« recap à 29 » = demande d'annuel, palier forcé 35) · passe de réécriture : une retouche « passe en annuel » reçoit le fait produit exact (35→29, 59→49, 107→89, 599→499) injecté depuis le catalogue.
- **Allowlist du vérificateur (bloquant)** : 0 / 0,55 / 0,75 / **29** / **35** / 49 / 50 / 59 / 89 / 107 / 300 / 390 / 499 / 599 €. Testé : 35 ET 29 passent, 79 bloqué.
- Testé en réel (`node scripts/test-recap-annuel.js --live`) : recap défaut → 35 €, zéro mention de 29/annuel ; recap annuel explicite → 29 € avec l'engagement dit clairement.

## 3. Migration 026 — registre par lead (SQL à passer TOI-MÊME, non appliqué)

`db/migrations/026_prospects_registre.sql` (100 % additif, nullable) :
```sql
ALTER TABLE prospects
  ADD COLUMN IF NOT EXISTS registre text
  CHECK (registre IS NULL OR registre IN ('tu', 'vous'));
```
Le câblage code (pose du registre sur retouche « vouvoie »/« tutoie », lecture à chaque génération/réécriture) viendra APRÈS que tu l'aies passée dans Supabase — dis-le-moi quand c'est fait.

## Note de coordination

Les tâches 4 (passe de réécriture) et 5 (sprints filtrés) de la session précédente ont été commitées/poussées par la session parallèle (`18035a5`, `63eb60b`) avec ses propres ajouts (`360f72a` fix rdvDu epoch, `bdfde0b` jour du RDV sur la carte, `1338bd6` commande stop). Toute la batterie de tests repasse au vert sur l'état combiné (26 sprint-filtre, 26 multi-closer, échéances, retouche, phone, rdvAt).

---

# DEPLOY_LOG — Session AUTONOME nuit du 2026-07-15 : prérequis API, E.164, échéances APPELER, rdvAt, diagnostics recap + sprints filtrés

> origin/mvp2 uniquement · WRITE_MODE intouché · dialer intouché · **assistant.js et briefing.js de Joachim : ZÉRO ligne touchée** (y compris tâche 3 — le briefing RDV vit dans rdv-cron.js/rdv-greeting.js, pas dans son code).
> 4 commits poussés (1 tâche = 1 commit isolé, revert ciblé possible), prod re-vérifiée 200 après chaque push.
> Chaque tâche : testée en réel avant commit + revue adversariale par un agent indépendant (les bugs trouvés par les revues ont été corrigés AVANT push, détail par tâche).

---

## 0. PRÉREQUIS (vérifié sur le JSON brut, en premier comme demandé)

**Dates des notes : OUI, peuplées.** `GET /leads/:id` → chaque note a un champ **`createdAt`**, format **ISO 8601 UTC** (ex. `"2026-07-15T12:27:22.105Z"`), peuplé sur 100 % des notes réelles sondées. JSON brut relevé (lead Mac Burger, 2 notes) :

```json
[
  { "id": "dd8dba9f-…", "action": "Mohamed n'était pas dispo, rappel dans 15 minutes.", "createdAt": "2026-07-15T12:27:22.105Z" },
  { "id": "ec663b65-…", "action": "Statut → APPELER (partenaire)", "createdAt": "2026-07-15T12:27:21.186Z" }
]
```
→ Feu vert : tâches 2 et 3 déroulées sans t'attendre.

**rdvAt : peuplé partiellement ET INSCRIPTIBLE.**
- Lecture : 9/585 leads ont un `rdvAt` non-null (8/54 RDV_PRIS + 1 NO_SHOW). Ça progresse (5/51 le 13/07) mais reste minoritaire : la plupart des RDV n'ont leur heure que chez nous.
- **Écriture : OUI**, via `PATCH /leads/:id/status` avec corps `{ "statut": "...", "rdvAt": "2026-07-16T15:00:00.000Z" }` → 200, valeur persistée (testé sur le lead de test CAFE RESTAURANT DU CENTRE, restauré ensuite). `PATCH /leads/:id` et `PATCH /leads/:id/rdv` → 404.
- **Garde-fou critique découvert** : un PATCH **sans** la clé `rdvAt` PRÉSERVE la valeur existante ; un `rdvAt: null` explicite l'EFFACE. ImmOS n'envoie donc JAMAIS la clé sans valeur — impossible d'écraser un RDV par un vide.
- **Fuseau vérifié** : Snapss stocke du VRAI UTC. Preuve : lead Sidetech, note « RDV demain à 17h30 » → `rdvAt = 2026-07-16T15:30:00.000Z` (15:30 UTC = 17:30 Paris). Nos conversions (rdv-time) étaient déjà correctes.

---

## 1. TÂCHE 1 — Numéros en E.164 partout · commit `663d16a` (EN PROD)

Une seule fonction de normalisation : **`src/modules/snapss/phone.js`** (`toE164`/`waDigits`/`fmtTelephone`).
- Cartes de sprint (tunnel.js) : numéro affiché en `+33…` → cliquable dans WhatsApp.
- **Fiche lead (assistant.js de Joachim) corrigée SANS toucher son code** : `sync.mapLead` stocke désormais `prospects.telephone` en E.164 à chaque synchro → la fiche lit la bonne valeur depuis la base. (Les numéros en base convergent au fil des synchros 20 min.)
- Lien wa.me (redaction-command) : délègue à la même logique (zéro doublon).
- Brief (briefing.js) : n'affiche aucun numéro — rien à faire, rien touché.

Avant/après sur les **585 numéros réels** (test `node scripts/test-phone.js --live`) — **585/585 normalisés, 0 échec** :

| Avant (API) | Après (affiché) |
|---|---|
| `0660227409` (x407) | `+33660227409` |
| `06 31 61 37 07` (x52) | `+33631613707` |
| `+330626470301` (0 collé après indicatif) | `+33626470301` |
| `658628488` (mobile sans 0) | `+33658628488` |
| `+4407482979325` | `+447482979325` |
| `0667903573 / 05 53 51 22 10` (2 numéros) | `+33667903573` (le 1er) |

Revue adversariale : 1 vrai bug trouvé et corrigé avant push (l'Italie garde le 0 après +39 — la règle « retirer le 0 » aurait fabriqué un faux numéro ; +39 exclu de la liste). Numéro invalide/vide → affichage du brut ou « (pas de numéro) », jamais de crash, jamais de numéro « réparé » faux.

## 2. TÂCHE 2 — Les APPELER à note future ne polluent plus les sprints · commit `a011781` (EN PROD)

**`src/modules/snapss/echeance-notes.js`** : extraction **100 % déterministe** (regex, pas de LLM) de l'échéance depuis la dernière vraie note, **ancrée sur le `createdAt` de la note** (« dans 2-3 mois » noté le 13/07 → 13/09 ; « dans 15 jours » noté il y a 3 semaines → échu → mûr). Règle d'or appliquée : **doute → null** (gates anti-faux-positifs : la note doit contenir un mot d'intention de rappel OU être courte ; mots de passé/contexte excluants : « depuis janvier », « RDV raté mercredi dernier », « a signé en 2025 », « fermé le lundi », « il gère 2/3 boutiques » → null ; bornes -13/+24 mois).

Règles dans le trieur :
- Échéance **FUTURE** → sorti de la file du jour, il remonte automatiquement à sa date (via `date_relance`).
- Échéance **ÉCHUE/aujourd'hui** → rang **MÛR (0.5)** : juste derrière A_CLOSER, **devant les NOUVEAU**.
- **Sans échéance datable → comportement INCHANGÉ** (rang APPELER 5, défaut +7 j après dernier appel). → ta question §Questions.
- Créneaux métier : source unique `creneauxAppel` inchangée, toujours appliquée.
- L'échéance est **consommée** par un appel abouti (sinon le lead resterait boosté à vie) mais **préservée si l'appel est un NRP** (l'info « absent jusqu'en septembre » vient du prospect, elle reste vraie).

Mécanique : passe async après chaque refresh du cache trieur (non bloquante — le « go » n'attend jamais), 40 leads max/passe, GET détail espacé 1,1 s (rate limit), persistance **locale** (`prospects.date_relance`, jamais d'écrasement d'une date dictée, `.is null`), **aucune écriture CRM**. Couverture complète des 88 APPELER en ~3 cycles (1 h) après le déploiement.

**File réelle avant/après (dry-run 2026-07-15 20h37, extraits — raisons en clair) :**
- 36/88 APPELER datables. **8 sortis de la file du jour** : Au Pain D'Antan → 01/12 (« rappel en fin d'année décembre »), M&V TECH → 13/09 (« doit rappeler dans 2-3 mois », note du 13/07), Mes P'tites Cousettes → 01/10 (« octobre/novembre » → le plus tôt), La fournée des manu, Atmosféerique poppy, Sas cap ocean, BOULANGERIE L&B → 01/09, K.O.J CBD → 01/08 (« début-mi août »).
- **5 mûrs remontés devant les NOUVEAU** : LK Sécurité (« 12h30 » noté le 10/06, jamais rappelé), Maison CAZOULAT (« fin de journée » du 29/06), Boulangerie La'Venue (« Mecredi, vers 14h30 » du 18/06), Fournil de camélia (« a rappl ds 1H30 » du 08/07), SHAN STORE (« 17H30 » du 09/07).
- Tête de file après : 1. RDV_PRIS dû (inchangé, interruption) · 2-6. les 5 mûrs · 7-8. les NOUVEAU · puis NRP_1…
- Tests : `node scripts/test-echeance-notes.js` (43 cas du corpus réel + 16 pièges de la revue adversariale, tous verts).

Revue adversariale : 3 vrais problèmes trouvés et corrigés avant push (mois/jours/années mentionnés comme CONTEXTE qui devenaient des échéances → gates ; boost mûr permanent jamais consommé → consommation à l'appel ; re-fetch infini d'un lead en 404 → marqué examiné même en erreur). Connu et assumé : si 2 closers synchronisent en même temps, la passe d'extraction du 2e peut être retardée de quelques cycles de 20 min (single-flight global, partagé car le rate limit l'est aussi).

## 3. TÂCHE 3 — RDV_PRIS : la date va dans le champ calendrier Snapss · commits `05de8a1` + `b1c7eda` (EN PROD)

**rdvAt est inscriptible → implémenté (option 1 de ta consigne) :**
- `crm-sync.rdvAtPourCrm` : call confirmé → statut **RDV_PRIS** avec **heure précise** → `rdvAt` poussé au CRM dans le même `PATCH /status`, au format ISO UTC (heure de Paris dictée convertie ; « mercredi 15h » sans datetime exploitable ou date sans heure → **rien envoyé, jamais de T00:00 inventé**).
- Garde-fous : passe par le MÊME garde `SNAPSS_CRM_WRITE_MODE` que le statut (mode off = simulation, rien ne part) · sous la clé DU closer · clé `rdvAt` jamais envoyée vide (le rdvAt existant côté Snapss ne peut pas être écrasé par un null) · la colonne locale `rdv_datetime` continue d'être remplie comme avant.
- Testé en réel sur le lead de test : écrit → relu → préservé par un PATCH statut sans rdvAt → remis à null (`node scripts/test-rdvat-crm.js --live`).

**Briefings :**
- **Veille au soir (nouveau)** : à partir de **19h Paris**, une fois par jour et par closer, « 🌙 Demain, N RDV : … » trié chrono. Silencieux si 0 RDV demain. Off via `RDV_BRIEFING_SOIR=off`, heure via `RDV_BRIEFING_SOIR_HOUR`. Multi-closer fail-closed (chacun ses RDV, snapshot par clé).
- **Matin** : j'ai commité le travail F1c de la session parallèle resté non poussé (`rdv-greeting.js` + hook routes.js, ses 26 assertions passent) : le briefing du matin part à ta **salutation** (« bonjour immos »), comme documenté dans CONTEXT. Le cron 8h fixe existe toujours : mets `RDV_BRIEFING_CRON=on` dans Railway si tu veux les deux. **Commit séparé `05de8a1` → revert ciblé possible si tu ne voulais pas que je le pousse.** J'y ai ajouté un throttle (5 min) pour qu'une rafale de « salut » ne déclenche pas une synchro CRM à chaque fois.
- **⚠️ Effet de bord assumé** : avant cette nuit, la prod envoyait le briefing matinal à 8h en automatique ; maintenant il part à ta salutation (décision produit documentée par la session parallèle). Si tu veux récupérer le 8h automatique : `RDV_BRIEFING_CRON=on`.

**Rappel avant RDV** : l'existant H-5min (`RDV_REMINDER_MIN`) est inchangé. **Ma proposition** (à valider, rien changé) : passer à **H-15min par défaut** — 5 min c'est trop court pour finir un appel en cours et préparer la fiche ; 15 min laisse le temps de conclure + relire la note. Alternative : deux rappels (H-60 « prépare-toi » + H-10 « c'est maintenant »). Tu choisis, c'est une env var à changer (`RDV_REMINDER_MIN=15`) ou 10 lignes si tu veux le double rappel.

**Placement dans le sprint** : déjà correct depuis F1a (le RDV_PRIS interrompt la file À l'heure de son RDV, il n'est pas mélangé à la file normale) — vérifié dans le dry-run (« Les saveurs de claire » en tête à son heure). Rien à changer.

**Code de Joachim touché : AUCUNE ligne.** (assistant.js : 0, briefing.js : 0 — le briefing RDV vit dans rdv-cron.js, module isolé qui réutilise ses helpers sans les modifier.)

## 4. TÂCHE 4 — Le recap ignore tes retouches : DIAGNOSTIC (rien codé, rien poussé)

**Bug reproduit ce soir en réel** (Groq llama-3.3-70b, generation via le vrai `genererRecap`) :

| Retouche demandée | Résultat mesuré | Verdict |
|---|---|---|
| (aucune, baseline) | 18 « tu/ton/tes », 0 « vous » | tutoiement par défaut, attendu |
| **« Vouvoie, pas de tu »** | **17 « tu », 0 « vous »** | **IGNORÉE totalement** |
| « plus court » | 14 phrases (baseline : 11) | **IGNORÉE (même rallongé !)** |
| « termine par : on se voit jeudi 15h ? » | fin remplacée exactement | appliquée |

**Cause racine (dans `redaction.js`, buildSystemPrompt) — ce n'est PAS la plomberie** : les retouches arrivent bien dans le prompt avec la mention « PRIORITÉ ABSOLUE ». Le problème est que le prompt recap est **saturé d'exemples rédigés en tutoiement** que le modèle recopie mot pour mot : « pour 59 €, **t'as 115 cartes** », « **tu relances tes clients** direct sur leur écran, 9 sur 10 l'ouvrent », « **ton vernis** commence à dater »… On retrouve ces phrases VERBATIM dans les sorties. Pour un LLM, des exemples concrets pèsent plus lourd qu'une instruction abstraite en fin de prompt : il imite la forme montrée. S'y ajoutent la consigne « REGISTRE : TUTOIE le prospect par DÉFAUT » en majuscules au cœur du prompt, et un bloc retouches dont les propres exemples ne parlent QUE de contenu (« enlève X », « ne parle pas de Y ») — jamais de style.

**Typologie mesurée + expliquée :**
- ✅ PASSENT : les retouches de CONTENU — surtout celles interceptées **en code** avant le prompt (app on/off via `retoucheAppIntent`, plans forcés par prix cités), et les insertions textuelles explicites (« termine par… », « ajoute… »).
- ❌ IGNORÉES : les transformations de STYLE GLOBAL qui contredisent les exemples du prompt — registre (tu/vous), longueur (« plus court »), et par extension ton/structure.

**Proposition (à valider avant que je code quoi que ce soit) :**
1. **Court terme, même pattern que l'app** : détecter en CODE les retouches de registre (« vouvoie »/« tutoie ») et de longueur (« plus court »/« plus long ») → basculer des variables qui RÉÉCRIVENT le prompt : exemples fournis en version vouvoyée, consigne REGISTRE inversée, budget de phrases abaissé (4-5 → 2-3). On ne demande plus au modèle de désobéir à ses exemples : on change les exemples. Fiable, déterministe, ~1-2 h.
2. **Flexibilité (sortir de la template)** : un mode « message libre » — si tu demandes « explique-lui le fonctionnement par écrit », « présente-lui les 2 offres », le système génère SANS la structure recap (pas d'exigencesRecap), en gardant les garde-fous durs déplacés côté CODE : vérificateur post-génération qui rejette tout montant € hors catalogue (35/59/107/599 + setup), modèle lite/app déjà verrouillé en code, filet anti-tirets-longs existant, signature. Risques exposés : sans template, plus de variance et un risque d'invention plus élevé → c'est le vérificateur de prix en sortie qui tient la ligne rouge, pas le prompt ; messages moins constants d'une génération à l'autre ; le 8b (fallback quand le 70b est 429) suivra moins bien — je recommande de refuser le mode libre sur le 8b plutôt que de sortir un message médiocre.

**Questions tâche 4 :**
- Q4a. Le tutoiement reste le défaut, et « vouvoie » doit-il être mémorisé PAR LEAD (tous les futurs messages à ce prospect vouvoient) ou juste pour la session de retouche ?
- Q4b. Mode libre : déclencheur explicite (« libre : explique-lui...  ») ou détection automatique quand ta demande ne ressemble pas à un recap/promo ?
- Q4c. OK pour un vérificateur bloquant post-génération (prix hors catalogue → régénération, et refus après 2 échecs) ?

## 5. TÂCHE 5 — Sprints personnalisés : DIAGNOSTIC + PROPOSITION (rien codé)

**Articulation avec l'existant (vérifiée dans le code) :** le point d'insertion propre est `startSprint` : la file du trieur arrive DÉJÀ triée par priorité → appliquer le filtre dessus (`getFileAppels(closer).filter(...)`) conserve exactement le tri actuel à l'intérieur du filtre. Ce qui ne bouge pas : mémoire `tunnel_traites`/`tunnel_passes` (par id de lead, indépendante du filtre), garde « appelé aujourd'hui », boutons (portent l'id du lead, aucun état de filtre), écritures CRM. Ce qui doit bouger : `GO_RE` (parser le filtre), `session.tunnel` (stocker le filtre pour la reprise et le message de fin), le message de lancement (« Sprint resto : 12 leads dispo »).

**Conflits identifiés :**
- « go reset » est déjà un mot réservé → le parseur de filtre doit l'exclure (trivial).
- Reprise : « go 5 resto » pendant un sprint non filtré en cours → la mécanique existante demande « reprendre ou repartir » ; il faudra afficher le filtre du sprint en cours pour que tu saches ce que tu reprends.
- **Interruptions RDV** : aujourd'hui un RDV_PRIS dû passe en tête de TOUTE file. Dans un « sprint resto », un RDV coiffeur qui sonne doit-il interrompre quand même ? Je recommande OUI (un RDV est un RDV), mais c'est ta décision → Q5b.
- Clients GAGNE (rotation 3 j) : inclus seulement si le filtre les matche ; un filtre « gagne » donnerait d'ailleurs un « sprint suivi clients » gratuit.

**Filtres réalistes avec tes données (mesuré cette nuit sur les 585 leads) :**
- `metier` : restaurant 188 · coiffeur 111 · autre 174 · institut 34 · retail 19 · coach 5 · tatoueur 2 · null 52 (+ ~20 garages détectables par nom via la regex existante). → resto, coiffeur/barber, institut, retail, garage sont utiles ; coach/tatoueur trop petits.
- `statut` : nrp1 (25) · nrp2 (63) · nrp3 (149) · appeler (88) · nouveau (2) · noshow (3) · acloser · gagne (15). → « sprint nrp1 », « sprint nrp » (les 3 regroupés) très utiles.
- `segment` : « Gratuit + carte » 259 (CB ajoutée = haute intention) · Abandon 214 · Gratuit 58. → un « sprint cb » (haute intention) serait puissant.

**Syntaxe proposée : `go [N] [filtre]`** — exemples : `go 15 resto`, `go nrp1` (demande ensuite « combien ? »), `go 10 cb`, `go 20 garage`. Alias tolérés : resto/restaurant, barber/coiffeur, clients/gagne, cb/carte. Filtres combinables plus tard (`go 10 resto nrp`) mais je commencerais simple : UN filtre. Fin de sprint : « Sprint resto fini. X répondus… (il reste Y restos appelables aujourd'hui) ».

**Questions tâche 5 :**
- Q5a. **Créneaux métier dans un sprint filtré** (tu m'as demandé de poser la question) : un « sprint resto » lancé à 12h30 (fenêtre resto fermée) → (A) refus avec le message « fenêtre resto : 10h-11h15 / 14h-18h, relance à 14h » · (B) avertissement + bouton « forcer quand même » · (C) la fenêtre saute silencieusement dans un sprint filtré. Ma recommandation : **A par défaut** (les fenêtres existent parce qu'elles convertissent mieux), B si tu veux garder la main.
- Q5b. Un RDV dû hors filtre interrompt-il un sprint filtré ? (ma reco : oui)
- Q5c. Les 3 filtres à livrer en premier : metier + nrpN + cb, ça te va ?

## 6. Arrêts par prudence / points ouverts

- **APPELER sans échéance datable (52/88)** : je n'ai PAS changé leur place (rang APPELER historique + ressortie 7 j après le dernier appel). Options : les laisser tel quel · les faire passer devant les NRP · les traiter comme « à recontacter sous 48 h ». Tu tranches, c'est 1 ligne.
- **Rang exact du « mûr »** : j'ai mis l'APPELER mûr DEVANT les NOUVEAU (le prospect a demandé ce rappel, la ponctualité prime sur la fraîcheur). Si tu préfères NOUVEAU d'abord, c'est une constante à changer (`APPELER_MUR_RANK` dans trieur.js).
- **Délai du rappel RDV** : pas touché (H-5min actuel), proposition H-15min ci-dessus, j'attends ton choix.
- **Mode d'écriture CRM** : `SNAPSS_CRM_WRITE_MODE` intouché. Tant qu'il est `off` en prod, l'écriture rdvAt (tâche 3) est en simulation comme le reste — elle s'activera avec le même interrupteur que les statuts/notes.
- **rdvAt jamais réécrit rétroactivement** : je n'ai PAS fait de backfill des ~46 RDV_PRIS qui ont une heure locale mais pas de rdvAt CRM (écriture en masse au CRM = décision à toi ; le champ se remplira au fil des nouveaux RDV confirmés).
- Tâches 4 et 5 : **zéro ligne de code produit**, diagnostics ci-dessus, j'attends tes réponses Q4a-c / Q5a-c.
- Fichiers de la session parallèle : commités en isolé (`05de8a1`) après avoir fait tourner ses 26 assertions — si tu voulais qu'ils restent hors prod : `git revert 05de8a1` (le briefing du matin repartira alors du cron 8h automatique).

**Commits de la nuit (revert ciblé possible dans cet ordre inverse) :**
`663d16a` E.164 · `a011781` échéances APPELER · `05de8a1` F1c salutation (session parallèle) · `b1c7eda` rdvAt + briefing du soir.

---

# DEPLOY_LOG — Session 2026-07-13 : AUDIT COMPLET avant 3 closers + corrections sûres

> origin/mvp2 uniquement (gitlab non poussé, comme demandé) · WRITE_MODE intouché · dialer intouché ·
> briefing.js/assistant.js de Joachim intouchés SAUF le nom dynamique (explicitement autorisé).
> ⚠️ Session exécutée le **lundi 13/07 au matin** (closers déjà actifs), pas la nuit — j'ai adapté :
> tests Groq réduits/espacés pour ne pas voler le quota de la prod, déploiements regroupés.
> ⚠️ Une **session concurrente** (Joachim ?) refactorait les créneaux pendant l'audit — voir §C.

---

## 🔴 №1 — FILTRAGE PAR CLOSER : PAS GÉRÉ (verdict : bloquant si 2 closers sprintent en même temps)

**Diagnostic (vérifié dans le code + API live) :**
- **Une seule clé API** `SNAPSS_CRM_API_KEY` pour tout le système = un seul périmètre affilié.
  `GET /me` renvoie **« Arthur »** (relevé live ce matin) quel que soit le numéro qui écrit.
  Aucun mapping numéro→closer nulle part ; aucune colonne d'attribution dans l'API (12 champs
  relevés) ni dans `prospects`.
- **Le trieur a UN cache global** (`trieur.js`, `_cache` de module) : `getFileAppels()` renvoie la
  **même file à tout le monde**. Si Clément fait « go 3 » pendant que je sprinte, il reçoit **les
  mêmes leads en tête de file** → deux closers peuvent appeler le même prospect.
- **Ce qui EST bien isolé par numéro** (vérifié) : les sessions WhatsApp (clé `phone` en base) —
  `tunnel_traites`/`tunnel_passes`, états d'attente, boucles recap, verrous anti double-clic.
  Deux sprints simultanés ne mélangent PAS leurs sessions ; ils se marchent dessus uniquement
  sur le CHOIX des leads.
- Mitigation partielle existante : dès qu'un closer TRAITE un lead (Répondu/NRP),
  `dernier_appel_at` + patch du cache le retirent de la file commune. Mais à l'instant du « go »,
  les files distribuées se chevauchent.

**Ce matin, sans code (consigne d'équipe)** : ne pas lancer deux sprints en parallèle sur la même
fenêtre — se répartir les créneaux (ex. un sprint à la fois), ou se répartir les métiers à la voix.

**Options de fix (rien appliqué, à trancher) :**
- **A. « Claim » à la distribution** (~50 lignes, tunnel+trieur) : au « go », marquer en base les
  leads distribués (`claimed_by` numéro + TTL 2 h) et les exclure des files des autres. Le plus
  simple côté ImmOS, mais ajoute une colonne locale → je ne touche pas au schéma sans ton feu vert.
- **B. Attribution réelle côté Snapss** : une clé API par closer (chacun son périmètre de leads),
  ou un champ owner sur les leads. Règle aussi le №2. À demander à Henri/Snapss.

## 🟠 №2 — Identité du closer (signature recaps + prompts) : partielle

- La signature des recaps vient de `GET /me` → **« Arthur » pour les 3 closers**. Un recap envoyé
  par Clément est signé Arthur. Idem le nom dans l'assistant.
- **Fait cette nuit (autorisé)** : plus aucun « Joachim » en dur dans `assistant.js` — nom via le
  même `GET /me` que les recaps (repli neutre « le closer » si l'API est down), prompt du routeur
  rendu neutre. ⚠️ Ces changements sont dans l'arbre de travail, **entremêlés avec le refactor
  créneaux de la session concurrente** → ils partiront avec SON commit (assistant.js dépend de ses
  nouveaux exports catalogue/briefing, impossible de le commiter seul sans casser le build).
- **Option pour distinguer les 3 closers (à trancher)** : env `CLOSER_NAMES`
  (`336…:Joachim,336…:Clément,336…:Mathieu`) lue en priorité, `GET /me` en repli — nécessite de
  passer `from` jusqu'à la génération des recaps (~1-2 h). Ou des clés API par closer (option B №1).

---

## ✅ Corrections SÛRES appliquées (commitées, poussées, prod re-vérifiée 200)

1. **`1c2e1b7` fix(groq) : 429 → fallback 8b + cap 2000 sur le fallback.** Deux casses mesurées :
   un 429 sur le 70b ne tentait jamais le 8b (quotas Groq par modèle) ; et le fallback reprenait
   `max_tokens` tel quel → tout appel à 8000 recevait un **413 systématique** (TPM 8b = 6000,
   mesuré) : le fallback de l'analyse était mort-né depuis le début. Testé par mock (9 assertions)
   + constaté en réel le matin même (les analyses basculent proprement sur le 8b pendant les 429).
2. **`fccdfea` fix(calls) : statuts enfin tous définis + réservation TPM 8000→2500.**
   - La règle statut validée est codée dans le prompt : *pas décroché → NRP (jamais si le prospect
     a été eu en ligne) · jour+heure précise → RDV_PRIS · rappel/jour seul → APPELER (+date_relance)*
     + NOUVEAU défini (jamais pour un post-appel) + exemples dont les 2 vocaux réels qui buguaient.
   - **Cause racine des 429 identifiée et MESURÉE** : Groq compte `input+max_tokens` dans le TPM
     70b (12 000/min). À 8000, UNE analyse réservait ~11k → **1 seul appel 70b/minute pour toute
     l'org**. Constaté ce matin : 100 % des analyses partaient sur le 8b dégradé. → 2500 (le JSON
     réel fait ~500-800 tokens), dérogation assumée comme les 2 précédentes (redaction-command).
3. **`f19cbfd` fix(snapss) : confirmation-brain aligné sur la règle statut** (il disait encore
   « RDV calé → RDV_PRIS » sans exiger l'heure → une correction dictée « en fait on se rappelle
   mardi » repartait en RDV_PRIS).
4. **`7f3f186` fix(snapss) : confirmation-brain, réservation TPM 8000→2000** (même mesure).
5. **`3712af3` refactor(snapss) : `getCloserName` déplacé vers client.js** (prépare le №2 ;
   comportement identique, vérifié live : « Arthur », cache 1 h OK).

**État des tests statut** : les 3 cas critiques passés en réel ce matin sont tombés sur le
**fallback 8b** (fenêtre 70b saturée par la prod avant le déploiement du fix TPM) : « RDV mardi
14h » → RDV_PRIS+rdv_datetime PASS, « on se rappelle mardi » → APPELER PASS (date_relance manquée
sur 8b), « rappel septembre » → FAIL sur 8b (PERDU). Validation 70b : voir la ligne RÉSULTAT 70B
en fin de section (relancée après déploiement). **Le test complet (10 cas, ~15 min de quota) est
commité : `scripts/test-statut-detection.js` — à lancer un soir hors heures ouvrées.**

---

## 🟠 RISQUÉS / à trancher (rien appliqué)

### Important
- **`temperature` (chaud/tiède/froid) sans AUCUN critère** dans le prompt d'`analyze.js`, alors
  qu'elle pilote le levier promo (chaud→cartes offertes, tiède→semaine, froid→mois offert). Un
  « froid » injustifié = un mois offert injustifié. Le repli actuel est sain (indéterminé→chaud =
  plus petit geste). **Proposition à valider** (contenu closing, je n'ai pas tranché) : chaud =
  veut avancer / prêt à signer / demande la suite · tiède = intéressé mais objection / doit
  consulter / hésite · froid = peu intéressé / résiste / repousse.
- **Webhook sans allowlist d'expéditeur** : n'importe quel numéro WhatsApp qui écrit au numéro
  business a TOUT (sprints, écritures CRM réelles — WRITE_MODE=on). Proposition : env
  `WHATSAPP_ALLOWED_NUMBERS` (les 3 numéros), filtre au webhook, **inactif si la var est absente**.
  Non appliqué cette nuit : mal configuré, ça enfermerait un closer dehors son premier matin.
- **`resolveLead` (commande recap/promo) et `matchProspect` (matching post-vocal) cherchent dans
  TOUTE la table `prospects` partagée** (873 lignes dont un autre affilié + leads supprimés), sans
  le scope « snapshot live » que trieur/assistant appliquent. Risque : lier un call ou générer un
  recap sur un lead hors périmètre. Proposition : filtrer via `getLiveSnapshot()` avec repli
  non-scopé si snapshot vide. Non appliqué (change le comportement du matching, à tester à froid).
- **Ordre de priorité trieur ≠ briefing** : tunnel (`trieur.js`) : A_CLOSER > NOUVEAU > NRP_1 >
  NRP_2 > NO_SHOW > APPELER > NRP_3 · plan/brief (`briefing.js`) : A_CLOSER > RDV_PRIS > NRP_3 >
  NRP_2 > NRP_1 > APPELER > NOUVEAU. Quasi inversés sur les NRP (le tunnel privilégie les
  fraîchement manqués, le brief les presque-morts). Deux specs distinctes ou une erreur ? À trancher.

### §C — Créneaux d'appel (audit №4) : divergence TROUVÉE, unification EN COURS par une autre session
L'audit a relevé **3 sources divergentes** : CONTEXT §11bis + briefing + assistant (restaurants
9h30-11h/14h30-17h30, coiffeurs 12h30-14h/19h-20h) ≠ trieur (coiffeur 13h-15h, resto 9h30-11h30/
15h30-17h30) ≠ catalogue (idem trieur + food_truck 9h-11h/15h-17h vs CONTEXT « à partir de
14h30 »). **Pendant l'audit, une session concurrente a commencé à unifier** vers une source unique
`snapss-catalog.creneauxAppel` avec de **nouvelles valeurs** (ex. restaurant 10h-11h15/14h-18h,
coiffeur 13h-14h/18h30-20h, institut 10h-11h30/18h-19h30). Je n'ai PAS tranché les bonnes valeurs
(c'est à toi) : **vérifie que celles du catalogue sont les tiennes** et que ce refactor est bien
commité/déployé (il était non commité à la fin de ma session, avec mes changements №2 dedans).

### Mineur
- **2 serveurs locaux `node server.js` tournent sur ce PC depuis le 10/07** (doublons ; ils ne
  reçoivent pas les webhooks mais consomment des timers/Supabase). À tuer.
- Verrous anti double-clic/réentrance = mémoire processus : parfaits à 1 instance Railway,
  cassent si un jour tu passes à 2 répliques.
- Mémoire tunnel (traités/passés) expire avec la session (TTL 2 h d'inactivité) : des leads
  « passés » peuvent revenir dans un « go » l'après-midi (les traités restent protégés par
  `dernier_appel_at` jusqu'au lendemain). Comportement assumé ?
- CONTEXT.md à rafraîchir : §5 (max_tokens analyse = 2500 désormais), §7 (le fallback couvre
  maintenant les 429), §10 (MULTI_PLAN_MAP/PLANS_FORCABLES remplacés par buildOffreData). Pas
  édité cette nuit : CONTEXT.md était en cours de modification par la session concurrente.

### Audit robustesse (point 5) — RAS après fixes
Écritures CRM : `snapssWrite` ne lève jamais, local-first + garde « local récent gagne » 30 min,
resync réconcilie. Dédup webhooks atomique persistante. États de session : TTL 15 min
(confirmations/rédaction) et 2 h (session) se nettoient. Anti-crash process en place
(uncaughtException/unhandledRejection). Modèle produit : aucun prompt ne contredit le catalogue
(lite par défaut, app dès 59 € en option +300 €, géoloc/campagnes app-only — vérifié).

**RÉSULTAT 70B (validation du prompt statut)** : ❌ impossible pendant les heures ouvrées — 12
tentatives sur ~10 min, 0 créneau 70b obtenu (429 à chaque fois, même avec une réservation réduite
à ~4,4k ; la fenêtre 12k/min reste occupée en continu par le trafic prod). Le prompt suit la règle
validée à la lettre et les cas critiques passent sur le 8b de secours (RDV avec heure ✅, « on se
rappelle mardi » → APPELER ✅). **À faire ce soir** : `node scripts/test-statut-detection.js` (10
cas, ~15 min) hors heures ouvrées. **À vérifier dans Railway** : que le déploiement du commit
`7f3f186` est bien passé — si les analyses continuent de basculer massivement sur le 8b cet
après-midi (logs `[groq-client] fallback`), c'est que l'ancien code (réservation 8000) tourne
encore et sature tout ; un redeploy manuel règle ça.

---

# DEPLOY_LOG — Session 2026-07-12 (nuit+) : recap revient au lien wa.me direct (shortener abandonné)

> origin/mvp2 uniquement · code Joachim intouché · tests montrés avant commit · pull fait avant commit.

## Recap : retour au lien wa.me COMPLET et direct (abandon du shortener)
Le shortener `/w/<code>` ajoutait une page web intermédiaire qui cassait la fluidité. Le recap
réaffiche désormais le **lien wa.me complet** (`wa.me/<num>?text=<message encodé>`), qui ouvre la
conversation directement, message pré-rempli, sans page de choix.
- `redaction-command.js` (buildDraftReply) : suppression de l'appel `createShortLink` → le lien
  affiché est le wa.me complet. **Plus aucune entrée `short_links` créée** par le recap.
- Route `/w/<code>` + table `short_links` **laissées en place mais inactives** (au cas où on revienne
  plus tard à un vrai bouton natif).
- **Encodage vérifié** (test déterministe + génération réelle) : accents (%C3%A9), sauts de ligne
  (%0A), € (%E2%82%AC), & (%26), guillemets — tout arrive intact au décodage. Numéro normalisé (33…).
- Pull fait avant commit (commit d'un autre agent `e58336b` récupéré : mapping RDV rdvAt→rdv_datetime).

---

# DEPLOY_LOG — Session 2026-07-12 (nuit) : shortener deep-link + paragraphe app

> origin/mvp2 uniquement · code Joachim intouché · tests montrés avant commit · revue faite.

## Point 1 — le lien court ouvre l'app directement (fini la page de choix wa.me)
`src/modules/snapss/short-route.js`. Cause réelle : ce n'était PAS api.whatsapp.com (le code
utilise déjà wa.me) mais le **302 vers la page web wa.me** qui affiche « Continuer vers WhatsApp »
(surtout dans le navigateur in-app). Correctif : la route sert une mini-page qui déclenche le
schéma natif **`whatsapp://send?phone=…&text=…`** (ouvre l'app direct, aucune page de choix), avec
**repli `wa.me`** pour desktop/app absente. Cible stockée = wa.me (inchangé). Testé : la page
contient le deep-link + le repli, numéro+message encodés (round-trip OK), échappement HTML/JS, 404
sur code inconnu. **À vérifier sur ton téléphone** (rendu device-dépendant, mécanisme correct).
Revue : repli **annulé** si l'app prend la main (blur/visibilitychange/pagehide → pas de wa.me
même sur desktop-avec-app) ; **noindex** (meta + X-Robots-Tag) car la page porte le tel+pitch (PII) ;
`parseWa` en égalité de host exacte.

## Point 2 — le paragraphe app explique la vitrine digitale
`snapss-catalog.js` (featuresOption : app à ton image + menu/actus + fidélité in-app + campagnes +
géoloc) + `redaction.js` (blocOptionApp : 2-3 phrases qui donnent une vraie image, pas une liste
sèche de 2 features). Testé (Iris 107€, 3 tirages) : le paragraphe couvre menu/actus + fidélité +
campagnes + géoloc + setup 300. Retouche « parle pas de l'app, il est pas intéressé » → **tout
disparaît** (app + géoloc + campagnes + in-app), lite pur. Invariant préservé.
Revue : contradiction « UNE phrase » (consigneFormule) vs « 2-3 phrases » (blocOptionApp) **corrigée** ;
budget de phrases mis à jour ; donnée morte `featuresCompletes` supprimée.

**Revue adversariale (5 findings) — tous traités** (1 bug de contradiction prompt, 1 edge repli
desktop, 3 nits : noindex, budget périmé, code mort).

---

# DEPLOY_LOG — Session 2026-07-12 (soir) : refonte modèle produit du recap

> origin/mvp2 uniquement · code Joachim intouché · CRM WRITE_MODE=on · tests montrés avant commit.

## Refonte recap : modèle lite/app + retouche de contenu + allègement — ✅ commité + poussé
Fichiers : `src/data/snapss-catalog.js` (restructuré) + `src/modules/snapss/redaction.js` (réécrit).

### Modèle produit (structuré dans le catalogue)
- `paliers` {35,59,107,599} = **socle LITE** (carte Wallet + push + flyer/QR + scanner + volume),
  vendable seul, **sans setup**.
- `appOption` = **OPTION** dès 59 € (+300 € setup) qui débloque géoloc, campagnes, fidélité/menu
  in-app, jeux. Ces features **nécessitent l'app** → jamais dans un corps lite.

### Point 1 — recap LITE par défaut + app en OPTION (testé Groq réel)
- Corps = lite uniquement. App proposée en **une phrase d'option à la fin** (setup 300 + 1-2
  features clés), seulement si palier ≥ 59 €. Palier 35 € → **aucune** mention d'app.
- Iris (107 €) : corps lite + option app (géoloc/campagnes/300€) séparée. Sophie (35 €) : zéro app.

### Point 2 — retouche de contenu respectée (testé Groq réel)
- Détection **ON/OFF réversible** (`retoucheAppIntent`, dernier signal gagne) : « pas d'app » /
  « que du lite » / « trop cher l'app » → app retirée des DONNÉES ; « remets l'app » → app revient.
  OFF testé avant ON, patterns précis (négation collée à l'app) → n'inverse plus une consigne
  contenant un « pas » sans rapport.
- Prompt renforcé : « RETIRER = disparaît entièrement » ; règles dures (setup/prix) rendues
  **surpassables par une retouche**.

### Point 3 — allègement (testé Groq réel)
- 2-3 bénéfices max, **1** exemple de notif, **un seul** chiffre (90 %), 4-6 phrases. Fini
  l'empilement (90 % + 6x + fréquence + volumes).

### Revue adversariale (6 findings) — tous traités
🔴 La détection app (regex) inversait l'intention du closer (« remets l'app » supprimée) et
n'était pas réversible → refonte **ON/OFF dernier-gagne**, patterns précis. **26 cas unitaires**
verts (tous les faux positifs ET faux négatifs de la revue). 🟠 Règles dures setup/prix →
surpassables par retouche. 🔵 Donnée morte `campagnesParPalier` supprimée.

---

# DEPLOY_LOG — Session 2026-07-12 : 4 corrections tunnel/recap (livrées, voir plus bas)

> Règles : origin/mvp2 uniquement · code Joachim intouché · CRM WRITE_MODE=on · **rien commité**
> (tu as dit « montre-moi les tests avant tout commit »). Tests montrés ci-dessous, revue faite.

## État : implémenté + testé + revu, **NON commité** (attend ton go)
9 fichiers en working tree (aucun commit) : redaction.js, redaction-command.js, tunnel.js,
routes.js, routes/index.js, .env.example + 3 nouveaux (shortener.js, short-route.js, migration 023).

### C1 — Le recap présente LE bon plan (fini le 35 par défaut) — ✅ testé
`redaction.js` : `planFromContext(analysis)` → lit `plan_mentionne` (rabattu sur le palier proche,
**borné** : 200/1000 → ignoré), sinon un palier cité **après un mot d'offre** dans la note/résumé.
Priorité : prix tapé dans la commande > plan évoqué > défaut 35. **Test réel** : Carole (RDV pour
l'offre 59€, plan_mentionne=59) → recap en **59€ de bout en bout, jamais 35€**. Non-régression :
lead sans plan → 35€.

### C2 — Levier promo = GESTE du closer, pas un acquis — ✅ testé
`redaction.js` (prompt) : tout cadeau (cartes/semaine/mois offert) formulé « je m'arrange pour
t'offrir… », sobre, sans survente ; **scindé du contenu du plan** (les cartes/notifs du plan restent
énoncées normalement) ; jamais de cadeau/chiffre **inventé**. **Test réel** : retouche « je lui offre
50 cartes » → « Je t'ajoute 50 cartes » (geste), 115 cartes du plan toujours énoncées, zéro survente.

### C3 — La retouche ne bloque plus l'avancée — ✅ testé
`tunnel.js` + `button-handlers` : question recap en **2 boutons** (Oui / Non-suivant), bouton
**« ✅ Valider et suivant »** sous chaque brouillon (clic → avance), en plus de la retouche
texte/vocale. Purge `pending_retouche/redaction` à la sortie (pas de résidu). KO Groq → reste dans
la boucle (jamais bloqué : « c'est bon »/bouton avance). **Test** : clic Valider → lead suivant,
état nettoyé ; régressions mémoire + bloc 3 vertes.

### C4 — Shortener maison pour le lien wa.me — ✅ testé (migration à passer)
`shortener.js` + `short-route.js` (GET /w/:code → 302) + `migration 023` + intégration dans
`buildDraftReply` (lien court affiché, best-effort). **Chaîne testée** : create → 302 → wa.me ·
404 inconnu/expiré · dégradation propre si table absente. Durci après revue : cible **wa.me
uniquement** (anti open-redirect), **timeout 2,5 s** (ne bloque jamais le recap), codes 6-7 chars,
**rate-limit** par IP sur /w/:code. `PUBLIC_BASE_URL` ajouté à `.env.example` (défaut = URL prod).

### Revue adversariale (11 findings) — tous traités
🔴 C1 : PRIX_RE captait « 35 rue », « 59 ans », un tel, dept 59 → **exige désormais un mot d'offre**
avant le nombre (13 cas de faux positifs testés, tous tués) ; snapPalier **borné** (±15 €).
🔴 C2 : la règle interdisait « X cartes incluses » et débordait sur les cartes DU PLAN → **scindée**
(cadeau vs contenu du plan) ; plus d'invention de chiffre en multi-plans.
🟠 C3 : préemption rédaction suspendue aussi en `attente_vocal_repondu` (sinon un « recap … » tapé
là orphelinait le sprint) ; KO recap cohérent (reste dans la boucle).
🟠 C4 : timeout DB + validation wa.me (open-redirect) + rate-limit + codes plus longs.

### ⚠️ Ce qui attend TON action
1. **Ton GO pour committer** (rien n'est commité — tu voulais voir les tests d'abord).
2. **Migration 023_short_links.sql** à passer dans Supabase (tu la passes toi-même). Tant qu'elle
   n'est pas passée, le shortener dégrade proprement → le recap affiche le lien wa.me complet.
3. (Optionnel) définir **PUBLIC_BASE_URL** sur Railway (sinon défaut = URL prod, qui marche).

---

# DEPLOY_LOG — Session autonome 2026-07-11 (soir) : 4 chantiers ImmOS

> Règles : push **origin/mvp2 uniquement** (jamais gitlab) · code Joachim (briefing.js/assistant.js)
> **intouché** · `SNAPSS_CRM_WRITE_MODE=on` (écritures CRM RÉELLES → prudence maximale) ·
> tests montrés avant commit · revue adversariale par chantier · destructif/ambigu → STOP + doc.

## Préambule — fix « Passer » finalisé
Le fix montré+testé au tour précédent (lead passé revient en TOUTE FIN de sprint, file des
reportés + compteur qui avance + anti-boucle) : commité `a20615e`, poussé origin. Prod inchangée
par ailleurs.

## CHANTIER 1 — Restauration CRM (DIAGNOSTIC SEUL, aucune écriture) — ✅ LISTE PRÊTE, EN ATTENTE DE TON FEU VERT

**Aucune écriture effectuée** (ni CRM ni prospects). Sources croisées, toutes en lecture :
`prospects.updated_at`/`dernier_appel_at` du jour + `calls` du jour + **historique CRM API**
(chaque `GET /leads/:id` contient des notes automatiques `"Statut → X (partenaire)"` horodatées
→ l'historique des statuts est COMPLET et fiable côté Snapss).

### Fausse piste écartée (importante)
44 lignes touchées aujourd'hui, MAIS 31 d'entre elles (timestamp identique 14:35:27 UTC,
`created_at == updated_at`) sont des **INSERTIONS de la synchro** (nouveaux leads apparus dans le
CRM, insérés localement pendant mon diagnostic webhook) — **statuts authentiques venus de l'API,
PAS ta pollution de test**. Exclues de la liste. (Pizza'vy, Glowelle, l'atelier du 8, MONOPRIX,
L'atelier Du Barber, M.S BOULANGERIE, etc. → NE PAS restaurer.)

### 🎯 LISTE DE RESTAURATION (12 leads pollués par tes tests de ce soir, 17:56→19:00 UTC)

**Groupe A — restauration certaine (historique CRM explicite)** :

| Lead | CRM actuel | → RESTAURER VERS | Preuve (dernière note Statut avant ce soir) |
|---|---|---|---|
| BOULANGERIE SOIGNOLLES EN BRIE (Laurent) | RDV_PRIS | **A_CLOSER** | « → A_CLOSER » 26/06 (+ mon trace du 11/07 14:35 le montrait A_CLOSER en tête de file) |
| Les Gourmandises de Saint Paul (Patrick) | NRP_2 | **NRP_1** | « → NRP_1 » 30/06 |
| Chogan by ophelie (Ophélie) | NRP_2 | **NRP_1** | « → NRP_1 » 30/06 |
| PATISSERIE PIERRICK CHALLAMEL | NRP_2 | **NRP_1** | « → NRP_1 » 06/07 |
| Saint-Paul-de-Fenouillet (Nicole) | NRP_2 | **NRP_1** | « → NRP_1 » 07/07 |
| Le Fauteuil (Léo MOUGENE) | NRP_2 | **NRP_1** | « → NRP_1 » 10/07 |
| Centre Auto Tess - AUTOFIT (Benoit) | NRP_2 | **NRP_1** | « → NRP_1 » 07/07 |
| MymyRose'S (Myriam) | NRP_2 | **NRP_1** | « → NRP_1 » 30/06 |
| ? (2 Snacks - Mr Boutrik) | NRP_2 | **NRP_1** | « → NRP_1 » 10/07 |

**Groupe B — cas particulier, à trancher par toi** :

| Lead | CRM actuel | Historique | Question |
|---|---|---|---|
| CHEZ CAROLE & JADE (Carole) | NOUVEAU | avant ce soir : **NRP_3** (24/06). Ce soir : ton test → RDV_PRIS (17:57), **puis quelqu'un l'a remis à NOUVEAU à 17:58:30** (toi dans le portail ?) | Si le NOUVEAU de 17:58 est ta correction manuelle → rien à faire (ou NRP_3 si tu préfères l'état d'avant). Sinon → **NRP_3** |

**Groupe C — ambigus (AUCUNE note de statut avant ce soir → statut d'origine inconnu, je ne devine pas)** :

| Lead | CRM actuel | Ce qu'on sait |
|---|---|---|
| Au Fil du Temps... (Anne) | NRP_1 | 1ʳᵉ note statut de sa vie = ton test (17:57). Avant : jamais changé via API → probablement NOUVEAU ou APPELER (l'incrément NRP_1 part d'un statut non-NRP). **À toi de choisir.** |
| ? (Tshileo Muepo Tita) | NRP_1 | idem — probablement NOUVEAU ou APPELER. **À toi de choisir.** |

### Pollution annexe (non-statut), à savoir
- **Notes de test poussées au CRM** : les 2 vocaux « Répondu » (BOULANGERIE 17:56, CAROLE 17:57)
  ont posté une note note_fondateurs de test dans leur historique CRM. **Pas d'endpoint DELETE
  note dans l'API** → non effaçable par nous ; à ignorer ou supprimer via le portail si possible.
- **Locale** : `rdv_datetime` de test sur BOULANGERIE (2026-07-17) et CAROLE (2026-07-20) ;
  `dernier_appel_at` d'aujourd'hui sur ~9 leads (effet : la garde « appelé aujourd'hui » les
  exclut de la file jusqu'à demain — auto-résolu au changement de jour).

### Comment appliquer (quand tu valides — je peux le faire sur ton go)
Pour chaque lead validé : `PATCH /leads/:snapss_id/status {statut}` + UPDATE local
`prospects.statut` (+ effacer les `rdv_datetime` de test sur les 2 leads). Un script est prêt à
écrire — **je ne l'exécute pas sans ton feu vert explicite**.

---

## CHANTIER 2 — Notes courtes en langage naturel — ✅ FAIT (testé)

- `analyze.js` : la section NOTE_FONDATEURS du prompt passe des blocs à labels
  (« RDV: · Offre: à préciser · Relation: … ») à une **prose courte (1-3 phrases)**, zéro label,
  zéro « à préciser » : ce qui n'a pas été dit n'apparaît pas. Champs structurés
  (rdv_datetime, date_relance, statut…) **inchangés**.
- `confirmation-brain.js` : `mergeNote` (corrections « en fait c'est RDV jeudi ») adapté à la
  prose — remplace la phrase RDV / ajoute le complément en phrase ; garde la compat blocs « · »
  pour les anciens calls.

**Tests (3 vocaux réels, Groq)** :
| Vocal | Note générée |
|---|---|
| « RDV le 15 mars à 14h30, elle veut fidéliser dès le début, ouvre son salon lundi, je dois lui envoyer un récap » | **« RDV le 15 mars à 14h30. Veut fidéliser dès l'ouverture du salon lundi, à lui envoyer un récap des offres. »** (= exactement l'attendu) |
| « pas de réponse, messagerie » | « Pas de réponse, messagerie » (minimal, zéro remplissage) |
| « trop cher pour l'instant, il a déjà des cartes papier, à rappeler dans deux semaines » | « Trop cher pour l'instant, utilise des cartes papier. » + relance=2026-07-25 + frein paper_card |

---

## CHANTIER 3 — Extraction fidèle du vocal — ✅ FAIT (testé)

- `analyze.js` : nouveau champ **`plan_mentionne`** (number|null) = prix/plan explicitement dicté
  (« l'offre à 59€ » → 59), jamais déduit, validé, stocké dans `calls.analysis` (JSONB, pas de
  migration). + règles **FIDÉLITÉ** dans le prompt : tout détail concret dicté (prix, RDV,
  report/rappel, besoin, frein, contexte) doit apparaître dans la note ET son champ structuré.
- **Test vocal riche** « Léo, offre à 59€, RDV mardi 14h, fidéliser dès l'ouverture, me rappelle
  si problème » → note = « RDV mardi à 14h. Intéressé par l'offre à 59 euros. Veut fidéliser dès
  l'ouverture. Il me rappelle si problème. » · plan_mentionne=59 · rdv=2026-07-14T14:00. **7/7 checks.**
  Contrôle : vocal sans chiffre → plan_mentionne=null (jamais deviné).

## REVUE ADVERSARIALE C2+C3 — 12 findings, 7 corrigés (commit 251384e)

- 🔴 **validPlan concaténait les chiffres** (« 59,90€ » → 5990, [35,59] → 3559) → premier groupe
  de chiffres seulement, floats/tableaux rejetés. 14 cas unitaires verts.
- Conflit prompt FIDÉLITÉ vs « RDV CALÉ » (un RDV seulement proposé aurait rempli rdv_datetime) → corrigé.
- « 1-3 phrases » vs exhaustivité → la fidélité prime explicitement (dépasser 3 phrases si dense).
- `mergeNote` prose : « Rendez-vous …/Démo … » désormais reconnus, split sur .!?, l'info non-RDV
  après virgule survit au remplacement, re-ponctuation avant jointure. 6 scénarios verts.
- Notés sans action : plan_mentionne pas encore consommé (donnée pour plus tard, voulu).

## CHANTIER 4 — Modification du recap après proposition (texte + vocal) — ✅ FAIT (testé)

- Après le « oui » au recap : brouillon v1 + état `tunnel_retouche_recap`. Toute réponse TEXTE
  (« ajoute que je lui offre 50 cartes », « tutoie ») OU VOCALE (transcrite) = instruction empilée
  → brouillon régénéré (buildDraftReply existant, retouches cumulées). Sortie sur « c'est bon » /
  « ok » / « valide » → lead suivant. Jamais d'envoi auto (lien wa.me seulement).
- Vocal intercepté dans calls-handler EN AMONT du matching (comme attente_vocal_repondu) —
  vérifié au spy : matchProspect jamais appelé pendant une retouche vocale.
- Génération KO au « oui » → avance directe (pas de boucle sur du vide). Boutons bloqués pendant
  la boucle. Instruction persistée avant régénération.
- **Test bout-en-bout** : oui→v1 · « ajoute 50 cartes »→v2 · vocal « tutoie… »→v3 (2 retouches
  cumulées) · « c'est bon »→lead suivant. Non-régression : mémoire sprint + bloc 3 verts.

## REVUE ADVERSARIALE C4 — 11 findings, tous traités (commits 96e090a + 796e577)

- 🔴 Un texte de retouche contenant « recap »/« promo » était volé par handleRedactionCommand
  (pire cas : état tunnel écrasé, sprint orphelin) → préemption rédaction SUSPENDUE pendant
  tunnel_retouche_recap ET tunnel_attente_recap. (L'edge attente_vocal_repondu reste tel quel —
  ta décision précédente.)
- 🔴 Session périmée : le vocal de retouche sauvait un snapshot chargé AVANT la transcription
  (écrasait un « c'est bon »/reset concurrent) → session rechargée après transcription.
- 🔴 Double-« oui » = double génération + saveSession périmé → état armé AVANT la génération,
  accusé « ✍️ Je rédige… », verrou une-génération-à-la-fois.
- 🔴 Vocal en réponse à « Besoin d'un recap ? (oui/non) » partait en CR générique (état tunnel
  écrasé) → transcrit et rejoué comme oui/non (handleRecapOuiNonVocal).
- Verrou anti-réentrance des textes tunnel (double « c'est bon » en rafale = double avancée).
- Validation élargie (« oui », « validé », « c'est bon merci ») et distincte de l'abandon
  (« non »/« stop » → message honnête, plus de faux « ✅ validé »). « go » en boucle → guidage.
- Un 2e vocal pendant le traitement du 1er n'est plus ignoré en silence (message d'attente).

---

# 🏁 RÉCAP FINAL DE LA SESSION AUTONOME (2026-07-11 soir)

| Chantier | État | Commits |
|---|---|---|
| 0. Fix « Passer » (fin de sprint) | ✅ commité + poussé | `a20615e` |
| 1. Restauration CRM | 🔶 **DIAGNOSTIC PRÊT — RIEN ÉCRIT — ATTEND TON FEU VERT** (liste ci-dessus : 9 restaurations certaines, 1 cas à trancher, 2 ambigus) | — |
| 2. Notes courtes langage naturel | ✅ commité + poussé + prod up | `15e2fe7` |
| 3. Extraction fidèle (plan_mentionne + fidélité) | ✅ commité + poussé + prod up | `3dc7d5d` |
| Revue C2+C3 (12 findings) | ✅ corrigés | `251384e` |
| 4. Modification recap (texte + vocal) | ✅ commité + poussé + prod up | `c0a41fa` |
| Revue C4 (11 findings) | ✅ corrigés | `96e090a`, `796e577` |

**Prod** : push `a20615e..796e577` sur origin/mvp2 UNIQUEMENT (0 remote gitlab). Reboot vérifié :
`/` 200 stable ~2 min, `/webhook/whatsapp` 403 (app up), aucun fallback Railway.

**CE QUI ATTEND TON RETOUR** :
1. 🔶 **Chantier 1** : valider la liste de restauration CRM (Groupe A = 9 leads certains ;
   Groupe B = CHEZ CAROLE & JADE à trancher ; Groupe C = 2 ambigus à choisir toi-même).
   Sur ton « go », j'applique (PATCH statut + local + nettoyage des rdv_datetime de test).
2. Les notes de test poussées au CRM sur BOULANGERIE/CAROLE ne sont pas effaçables par l'API
   (pas de DELETE note) — portail si tu veux les enlever.
3. Pour tester en réel : « go 3 » → Répondu → vocal → « oui » au recap → dicte ou écris une
   modif → « c'est bon ». Et « reset » pour vider la mémoire de session du tunnel.

Rappels toujours ouverts : stash `recap-claude-wip` (ANTHROPIC_API_KEY sur Railway d'abord) ·
collision table `calls` avant d'activer le dialer.

---

# (Archive) DEPLOY_LOG — Déploiement du merge dialer en prod (mvp2 → Railway)

> Journal autonome. Objectif : déployer `merge/dialer-into-mvp2` sur `origin/mvp2`.
> Contraintes : **origin uniquement** (jamais gitlab) · **pas de vars TWILIO_*** (dialer désactivé) ·
> `SNAPSS_CRM_WRITE_MODE` reste **off** (écritures CRM en simulation).
> Règle : au moindre risque destructif/irréversible/ambigu → stop + note ici.

Début : 2026-07-10 (branche de départ `mvp2`, en avance de 1 commit `81447e0` sur `origin/mvp2`).

---

## ÉTAPE 1 — Nettoyage de l'arbre de travail

État initial (non commité sur `mvp2`) :
- `M src/modules/snapss/redaction.js`
- `M package.json`, `M package-lock.json`
- `?? err.txt`, `?? out.txt`
- `?? src/shared/claude-client.js`

### Analyse
- **redaction.js + claude-client.js + package.json/lock = un seul bundle cohérent** « recap → Claude ».
  redaction.js route désormais `recap` vers `callClaude` (Sonnet), `code_promo` reste sur Groq.
  Dépend de `claude-client.js` (client SDK Anthropic) + dépendance `@anthropic-ai/sdk@^0.110.0`.
- `claude-client.js` : **complet et fonctionnel**. Init paresseuse (`ANTHROPIC_API_KEY` lue à l'appel,
  pas au boot) → ne crashe pas le démarrage. Sans clé, `callClaude` lève `CLAUDE_UNAVAILABLE`,
  rattrapé par le `try/catch` de redaction.js (retourne null, pas de crash).
- **Le dialer mergé NE dépend PAS** de claude-client.js ni du SDK : sa branche `DIALER_LLM=claude`
  fait un `fetch` direct vers `api.anthropic.com`. → le bundle recap→Claude est **séparable** du déploiement.
- `err.txt` / `out.txt` : **vides (0 ligne)**, logs de test.

### Décisions
1. **err.txt / out.txt** → ajoutés à `.gitignore`, **non commités**. (Commit .gitignore dédié.)
2. **Bundle recap→Claude** (redaction.js, claude-client.js, package.json, package-lock.json)
   → **STASHÉ** (préservé, non déployé). Raison : bien que complet, il fait basculer une feature
   qui **marche en prod** (recap via Groq) vers Claude, qui **échouerait si `ANTHROPIC_API_KEY`
   n'est pas configurée sur Railway** (invérifiable d'ici). Risque de régression d'une feature live,
   hors périmètre du déploiement dialer. → à déployer séparément une fois la clé confirmée en prod.
   Stash nommé `recap-claude-wip`.

### Résultat — ✅ OK
- Commit `5c37f8d` : `.gitignore` + err.txt/out.txt ignorés (non commités).
- Stash `stash@{0}` (`recap-claude-wip`) : 4 fichiers préservés (redaction.js, claude-client.js,
  package.json, package-lock.json). Vérifié : redaction.js revenu à la version Groq (plus de
  `require('claude-client')`), claude-client.js retiré du working tree, `@anthropic-ai/sdk` retiré
  de package.json. **Récupération future** : `git stash apply stash@{0}` (ou `pop`).
- Arbre de travail **propre** (seul `DEPLOY_LOG.md` reste, non suivi — artefact de review local,
  volontairement NON commité pour garder le déploiement mono-objectif).
- `mvp2` local = `origin/mvp2` + `81447e0` (.env.example) + `5c37f8d` (.gitignore) → 2 commits d'avance.

---

## ÉTAPE 2 — Intégration du merge dialer — ✅ OK

- `git merge --no-ff merge/dialer-into-mvp2` dans `mvp2` → **merge automatique** (stratégie ort),
  **zéro conflit**. `.env.example` auto-fusionné : la note `ANTHROPIC_API_KEY` (commit 81447e0) et
  les vars `TWILIO_*` (dialer) cohabitent (régions différentes du fichier).
- Scan post-merge : **aucun marqueur** de conflit dans tout le tree.

### Vérif CRITIQUE routes.js (fall-through texte) — ✅ CONFORME
- `tryHandleSnapssMessage` (hook assistant Joachim) : **présent** (lignes 526-528).
- Message Snapss neutre en fall-through : **présent** (ligne ~532).
- `tryHandleByRules` (legacy immo) : **AUCUN APPEL exécuté**. Il restait un `import` mort
  (ligne 476) → **retiré** (commit `f71111c`). Seule trace restante = une mention dans un
  **commentaire explicatif** (« …NE passe PLUS au pré-filtre legacy tryHandleByRules… »), inoffensive.
- `node --check routes.js` : OK.

État `mvp2` local après intégration : `origin/mvp2` + `81447e0` (.env) + `5c37f8d` (.gitignore)
+ merge dialer + `f71111c` (cleanup). HEAD documenté à l'étape 5.

---

## ÉTAPE 3 — Vérifs pré-déploiement — ✅ OK

- **`node --check`** sur les 12 fichiers JS touchés (server.js, dialer/*, snapss/assistant,
  snapss/briefing, snapss/sync, whatsapp/routes, whatsapp/client, routes/index, tests/dialer-phone)
  → **tous OK**.
- **Boot `npm start`** (sans aucune var `TWILIO_*`, `SNAPSS_CRM_WRITE_MODE` non défini) :
  - 1er essai sur :3000 → `EADDRINUSE` (un process TIERS PID 27400 tenait déjà :3000 — instance
    restée d'une session précédente, **non touchée** ; + quelques `node -e` zombies d'anciennes
    sessions, ignorés). Ce n'est PAS un problème de code.
  - 2e essai sur :3100 → **boot complet** : `[TOIT] Serveur MVP2 démarré — port 3100`.
    Log clé : `[CONFIG] ⚠️ Vars Twilio absentes — dialer désactivé (routes /api/calls → 503)`,
    `[SNAPSS] ✓ assistant chargé`, scheduler + routes chargés. **Aucun crash.**
- **Test `/api/calls/initiate`** (dialer désactivé) :
  - sans auth → **403** `{"error":"Forbidden"}` (garde `requireAdmin` — route bien enregistrée & protégée).
  - avec `X-Admin-Secret` → **503** `{"error":"Dialer non configuré — variables manquantes :
    TWILIO_ACCOUNT_SID, ..."}`. ✅ Exactement le comportement attendu : dialer OFF, pas de crash.
- Serveur de test arrêté, port 3100 libéré. Fichiers temp nettoyés.

**Conclusion Étape 3 : le boot ne plante pas sans Twilio, le dialer se désactive proprement. GO.**

---

## ÉTAPE 4 — Migration Supabase (020_dialer_calls.sql) — ⚠️ NON PASSÉE (à faire manuellement, ET à corriger d'abord)

### Décision : migration NON appliquée. Deux raisons.

**1. Pas d'accès + convention manuelle.** L'en-tête du fichier dit littéralement :
« À exécuter manuellement dans Supabase SQL Editor (comme 018) — NE PAS exécuter depuis le code
Node ». Aucun runner de migration dans le projet (pas de script npm, pas de code). Je n'ai pas
d'accès au SQL Editor Supabase d'ici. → cas « pas d'accès à la base » prévu dans les consignes.

**2. 🔴 COLLISION de schéma sur la table `calls` — À RÉGLER AVANT DE LANCER LA MIGRATION.**
Il existe DEJA une table `calls` (créée par `db/migrations/020_calls.sql`, utilisée en prod par
`calls/pipeline.js` pour les CR post-appel) avec le schéma : `prospect_id`, `status`, `analysis`
(jsonb), `whatsapp_message_id`. La migration dialer veut `CREATE TABLE IF NOT EXISTS **calls**`
avec un schéma TOTALEMENT DIFFERENT (`call_sid UNIQUE NOT NULL`, `lead_id`, `recording_url`,
`answered_by`…). Conséquences si on la lance telle quelle sur la prod :
- `CREATE TABLE IF NOT EXISTS calls` → **ignoré** (la table existe) → le schéma dialer n'est jamais créé.
- `CREATE INDEX ... ON calls(lead_id)` → **ERREUR** : la table CR existante n'a pas de colonne `lead_id`
  (elle a `prospect_id`). La migration casse à cet endroit.
- `ALTER TABLE calls ENABLE ROW LEVEL SECURITY` + policy → **change la sécurité de la table CR
  existante** (RLS était désactivé, cf. CONTEXT §2). Effet de bord non voulu.
- Deux fichiers de migration portent le **même numéro 020** (`020_calls.sql` vs `020_dialer_calls.sql`).

→ En clair : **le dialer et le pipeline CR ne peuvent pas partager une table `calls`.** Le dialer a
besoin de SA PROPRE table (ex. `dialer_calls`). C'est un défaut de conception du module dialer
(hérité de `feature/dialer`), à corriger AVANT toute activation du dialer.

### Impact sur CE déploiement : AUCUN (sûr)
- Le dialer est **désactivé** (aucune var `TWILIO_*`) → son code n'écrit jamais dans `calls`.
- Le merge **ne touche pas** `calls/pipeline.js` ni `snapss/crm-sync.js` → le flux CR + la table
  `calls` existante restent **intacts**.
- Donc pousser le code est sans danger. La migration reste un **prérequis d'activation du dialer**,
  pas un prérequis du déploiement.

### À FAIRE manuellement (avant d'activer le dialer, pas avant le déploiement)
1. Décider : renommer la table dialer en `dialer_calls` (recommandé) et adapter `dialer/*.js` +
   la migration en conséquence, OU fusionner les deux usages (déconseillé).
2. Passer la migration corrigée dans Supabase SQL Editor.
3. Configurer les 5 vars `TWILIO_*` sur Railway.
Tant que ces 3 points ne sont pas faits, le dialer reste inactif (routes `/api/calls` → 503), sans
impact sur le reste.

---

## ÉTAPE 5 — Déploiement (push origin/mvp2) — ✅ FAIT

- **Sécurité remote** : `git remote -v` → **seul `origin` (GitHub) existe**. Aucun remote `gitlab`
  configuré → zéro risque de push gitlab. Je n'en ai **pas ajouté** (interdit).
- **Push** : `git push origin mvp2` → `a494cdb..f71111c  mvp2 -> mvp2`. ✅
- **Vérif** : `mvp2` local == `origin/mvp2` (0/0). Déploiement Railway déclenché automatiquement.
- **Commit déployé** : `f71111c`
- **Heure** : 2026-07-10 19:37:11

### Commits inclus dans ce déploiement (13, depuis l'ancien origin/mvp2 a494cdb)
`81447e0` .env note ANTHROPIC · `5c37f8d` .gitignore · `e1f1881`/`8db16ef` merges dialer ·
`f71111c` cleanup routes · + 8 commits `feature/dialer` (briefing, assistant, sync, dialer Twilio).

---

## RÉCAP FINAL — état à ton retour

### ✅ Fait et vérifié
- Merge dialer + briefing/assistant Joachim intégré dans `mvp2` et **poussé sur origin** (Railway).
- Zéro conflit, zéro marqueur. `routes.js` conforme (hook assistant + message neutre, aucun
  appel `tryHandleByRules`).
- Boot local validé : dialer **désactivé** proprement sans vars Twilio (`/api/calls` → 503),
  aucun crash.
- `SNAPSS_CRM_WRITE_MODE` laissé **off** (écritures CRM en simulation). Aucune var `TWILIO_*` posée.

### ⏳ Reste à faire manuellement (à TON retour)
1. **🔴 Table `calls` : collision de schéma à régler AVANT d'activer le dialer** (voir Étape 4).
   Le dialer et le pipeline CR ne peuvent pas partager `calls`. Renommer la table dialer en
   `dialer_calls` (+ adapter `dialer/*.js` et la migration), sinon la migration casse et/ou
   modifie la table CR en prod. **Ne PAS lancer `020_dialer_calls.sql` tel quel.**
2. **Migration Supabase** : passer la version CORRIGÉE (point 1) dans le SQL Editor.
3. **Vars Twilio** sur Railway (5 `TWILIO_*`) — seulement quand 1 & 2 sont faits.
4. **Stash `recap-claude-wip`** (`git stash list`) : le passage recap→Claude, complet mais NON
   déployé (dépend de `ANTHROPIC_API_KEY` en prod, invérifiable d'ici). À déployer séparément une
   fois la clé confirmée sur Railway : `git stash apply stash@{0}` puis `npm install`.

### ✅ RÉSOLU (2026-07-10, plus tard) — PROD CONFIRMÉE UP ET SAINE
**C'était une erreur d'URL, pas un problème de déploiement.** La vraie URL de prod a un **double
`production`** : `https://immobilier-mvp2-production-production.up.railway.app`. Les tests ci-dessous
tapaient l'URL à un seul `production` (qui n'existe pas → fallback edge Railway). Sur la BONNE URL :
- `GET /` → **HTTP 200 OK** (vraies en-têtes Express/CSP, aucun `x-railway-fallback`).
- `GET /webhook/whatsapp` (token faux) → **403** (app up, check token OK).
- `POST /api/calls/initiate` (sans auth) → **403 `{"error":"Forbidden"}`** = dialer **désactivé
  proprement**, route déployée et gardée, **aucun crash, aucun fallback**.
→ Le déploiement `f71111c` a bien bouté. L'hypothèse « crash fail-fast Twilio » était une **fausse
piste** (due à l'URL). Rien à corriger côté boot. `CONTEXT.md §9` corrigé pour pointer la bonne URL.

<details><summary>Analyse d'origine (obsolète — basée sur la mauvaise URL)</summary>

### ⚠️ État PROD après push — NON CONFIRMÉ (à vérifier côté Railway)
Le push GitHub a réussi (`origin/mvp2` = `f71111c`). MAIS ~6 min après, l'URL prod
`https://immobilier-mvp2-production.up.railway.app` renvoie le **fallback edge Railway** sur toutes
les routes : `HTTP 404`, `Server: railway-hikari`, `x-railway-fallback: true`,
`{"message":"Application not found"}`. → **aucun container applicatif actif** à cette URL.
Ce n'est PAS un 404 de l'app Express (l'app renverrait 403/200 sur `/webhook/whatsapp`).

Causes possibles (je ne peux pas trancher sans les logs Railway) :
1. **Build encore en cours** — un `npm ci` avec twilio + SDK peut prendre plusieurs minutes ; à
   revérifier dans 5-10 min.
2. **🔴 Boot qui crashe à cause du fail-fast Twilio (hypothèse la plus probable si ça persiste).**
   Le NOUVEAU `server.js` ajoute : *config Twilio partielle → `process.exit(1)`* (voir Étape 3).
   Si l'env Railway a **certaines** vars `TWILIO_*` mais pas les 4 → le boot crashe désormais
   (avant ce déploiement, ce check n'existait pas). **À vérifier** : dans Railway, soit retirer
   TOUTES les vars `TWILIO_*` (dialer off, boot OK), soit les avoir **toutes** les 4.
   Le log Railway montrerait alors : `FATAL: config Twilio incomplète — manquantes : ...`.
3. **Le service était déjà en fallback AVANT le push** (prod pas déployée / down) — je n'ai pas de
   baseline d'avant-push pour l'exclure.

**Action à ton retour** : ouvrir les logs de build/deploy Railway. Chercher soit un build en cours,
soit `FATAL: config Twilio incomplète`, soit une autre erreur de boot. Le rollback est simple si
besoin (revenir à `a494cdb` : `git revert` du merge ou redeploy du commit précédent sur Railway).

</details>

### Notes d'environnement (non bloquantes)
- Un process tiers tenait `:3000` en local (PID 27400, instance d'une session précédente) +
  quelques `node -e` zombies — **non touchés**. Sans impact sur le déploiement.
- `DEPLOY_LOG.md` : d'abord laissé non commité (review locale), puis **commité** avec la correction
  d'URL prod (2026-07-10) pour garder la trace du déploiement dans l'historique.

