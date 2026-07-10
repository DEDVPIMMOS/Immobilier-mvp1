# DEPLOY_LOG — Déploiement du merge dialer en prod (mvp2 → Railway)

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

