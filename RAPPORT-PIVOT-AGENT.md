# Rapport — Pivot agent conversationnel ImmOS (nuit du 2026-07-24)

> Travail autonome (Arthur absent). 8 commits poussés sur `origin/mvp2` uniquement.
> **⚠️ L'agent est DÉSACTIVÉ par défaut : rien ne change en prod tant que la variable
> `IMMOS_AGENT=on` n'est pas posée sur Railway.** C'est LA décision de sécurité de la nuit
> (détail en fin de rapport). Pour activer : Railway → variables → `IMMOS_AGENT=on` → redeploy.

---

## 1. Architecture retenue

```
Message WhatsApp entrant
│
├─ BOUTON (button_reply) ──────────────► handlers existants (tunnel_*, …)   [JAMAIS d'agent]
│
├─ AUDIO
│   ├─ états tunnel/cr (vocal Répondu, retouche recap, oui/non recap, cr ciblé)
│   │                  ─────────────────► handlers existants                [inchangé]
│   ├─ confirmation de CR fraîche ──────► confirmation-brain               [inchangé]
│   ├─ SPRINT ACTIF (session.tunnel) ───► pipeline CR direct               [inchangé]
│   └─ HORS SPRINT (flag on) ───────────► transcription (1 seule fois)
│                                          └─► AGENT : récit d'appel → outil traiter_compte_rendu
│                                                       (pipeline CR SANS re-transcription)
│                                                     question → réponse directe
│                                          (LLM down → repli pipeline CR historique)
│
└─ TEXTE
    ├─ slash commands legacy (/appel, /qualification, /lead)                [inchangé]
    ├─ commande recap/promo (mot-clé) ──► redaction-command                 [fast-path conservé]
    ├─ commande « cr [lead] » ──────────► cr-libre                          [fast-path conservé]
    ├─ go/stop/reset + états tunnel ────► tunnel                           [fast-path conservé]
    ├─ attente_confirmation_lead ───────► handleLeadConfirmation            [inchangé]
    ├─ états rédaction ─────────────────► redaction-command                 [inchangé]
    ├─ ⭐ AGENT (flag on, états repos + agent_confirm_crm)
    │    · oui/non d'une proposition CRM → traité en DÉTERMINISTE, sans LLM
    │    · salutation pure → re-déléguée à rdv-greeting (briefing RDV, format identique)
    │    · TOUT LE RESTE → Groq 70b + outils (répond OU agit)
    └─ (flag off) cascade historique : assistant à intents → fallback « J'ai pas capté »
```

Principe : **l'agent remplace le cerveau (assistant à intents + fallback), pas la plomberie.**
Les formats visibles (cartes de sprint, boutons, confirmations de CR, brouillons recap) sont
produits par le code existant, appelé par les outils — identiques au pixel près.

## 2. Les 9 outils implémentés (`src/modules/snapss/agent-tools.js`)

| Outil | Input | Output / effet | Réutilise |
|---|---|---|---|
| `lancer_sprint` | `{nombre: int, filtre?: string}` | Terminal — envoie les cartes (ou « hors créneau ? forcer », ou file vide) | `handleTunnelText("go N filtre")` → startSprint, garde-fous inclus |
| `stop_sprint` | `{}` | Terminal — bilan du sprint | `handleTunnelText("stop sprint")` |
| `chercher_lead` | `{nom_ou_entreprise}` | JSON complet à l'agent : fiche + notes CRM (GET /leads/:id) + 3 dernières analyses d'appels + date_relance/rdv/dernier appel | matchProspect + resolveLead + fetchLeadDetail + table calls |
| `pipeline_overview` | `{}` | Données à l'agent : digest (compteurs par statut, chauds, nouveaux) + RDV du jour avec heures + à rappeler aujourd'hui + déjà appelés aujourd'hui | buildDigest (assistant) + calculs JS sur les rows cachées |
| `briefing_jour` | `{detail?: bool}` | Terminal — plan d'appels envoyé tel quel (chiffres 100 % déterministes) | briefing.buildPlan + formatPlanCondensed/Detail |
| `rediger_message` | `{lead_nom, type: recap\|promo}` | Terminal — flux rédaction complet (résolution, brouillon, lien wa.me, boucle retouche) | `handleRedactionCommand` |
| `fiche_lead` | `{nom_ou_entreprise}` | Terminal — fiche formatée (tel cliquable, statut, frustrations, 3 notes, dernier CR) | même loader que chercher_lead |
| `mettre_a_jour_crm` | `{lead_id, statut?, note?}` | Terminal — ARME une proposition + question « Tu confirmes ? (oui/non) ». **N'écrit jamais rien.** | writeStatut/postLeadNote après « oui » seulement |
| `traiter_compte_rendu` | `{}` (vocal uniquement) | Terminal — pipeline CR historique sans re-transcription | processCall(+pretranscribed) → matching → confirmation |

Outils « terminaux » = ils envoient eux-mêmes les messages WhatsApp → la boucle s'arrête sans 2e
passage LLM (pas de doublon, pas de latence ajoutée).

**Garde-fou CRM côté code (pas seulement prompt)** : `mettre_a_jour_crm` stocke la proposition en
session (état `agent_confirm_crm`, TTL 10 min). Le « oui »/« non » du closer est intercepté par
`agent.js` en regex déterministe AVANT tout appel LLM. Sans « oui », zéro écriture ; avec « oui »,
l'écriture passe par `crm-sync.writeStatut` (et reste sous `SNAPSS_CRM_WRITE_MODE`). Un match
ambigu de lead ne peut jamais armer une proposition.

## 3. Prompt système complet (généré, avec le digest injecté à la place du marqueur)

```
Tu es ImmOS, le bras droit de Arthur, closer commissionné chez Snapss (cartes de fidélité digitales pour commerces physiques : carte Wallet + notifications push + flyer QR, application en option). Tu lui parles sur WhatsApp.

TON STYLE : français, tutoiement, direct, concret. Pas de flatterie, pas de blabla. Une recommandation claire plutôt qu'une liste d'options. Si une idée est mauvaise, dis-le. Réponses courtes (3-6 phrases) sauf si Arthur demande un plan détaillé. Jamais de tiret long.

TES OUTILS : la question touche un lead ou le pipeline → outil OBLIGATOIRE avant de répondre (données réelles uniquement). Question générale (météo, culture, conseil perso, gestion d'énergie) → réponds directement, sans outil.
- Lancer/enchaîner les appels → lancer_sprint · arrêter → stop_sprint
- Question/conseil sur UN lead → chercher_lead d'abord, puis réponds avec SES données
- « fiche X » → fiche_lead · état du pipeline → pipeline_overview (ou le CONTEXTE ci-dessous)
- « brief », « organise ma journée » → briefing_jour
- Brouillon recap/promo pour un prospect → rediger_message
- Changement de statut/note DEMANDÉ EXPLICITEMENT par le closer → mettre_a_jour_crm
[si vocal] - Ce message est un VOCAL TRANSCRIT : s'il RACONTE un appel avec un prospect (compte-rendu), appelle traiter_compte_rendu. Ne résume jamais un CR toi-même. Si c'est une question/consigne, traite-la normalement.

RÈGLES ABSOLUES :
1. N'invente JAMAIS une donnée sur un lead. Fiche pas chargée → chercher_lead d'abord. Tout chiffre que tu cites vient du CONTEXTE PIPELINE ou d'un outil, sinon tu ne le cites pas.
2. Écriture CRM : UNIQUEMENT si Arthur l'a demandée explicitement (« passe-le en NRP », « note que… »). Si TOI tu penses qu'un statut devrait changer, tu le SUGGÈRES en texte, tu n'appelles pas l'outil. Toute écriture repasse de toute façon par sa confirmation oui/non.
3. Prix : uniquement ceux du catalogue ci-dessous, jamais un autre chiffre.
4. Heure de RDV : uniquement si elle est dans les données. Jamais devinée, jamais inventée.
5. N'annonce JAMAIS qu'une action est faite (écriture CRM, sprint, message) si l'outil ne l'a pas réellement exécutée dans CE tour. Un outil qui répond ÉCHEC = l'action n'a PAS eu lieu : dis-le tel quel et propose la suite.

CATALOGUE SNAPSS (prix mensuels SANS engagement, les seuls à citer spontanément) :
- 35 € : 65 cartes, 500 notifs/mois, 1 scanner
- 59 € : 115 cartes, 2000 notifs/mois, 2 scanners
- 107 € : 235 cartes, 5000 notifs/mois, 4 scanners
- 599 € : 1500 cartes, 50000 notifs/mois, 20 scanners
- Option app (dès 59 €) : +300 € de setup one-shot. Essai gratuit 7 jours.
- Annuel (29/49/89/499 €/mois avec engagement) : SEULEMENT si le closer le demande.
Leviers si le prospect résiste (on n'escalade jamais sans résistance) : chaud → 50 cartes sur le premier mois (100 si palier 59 € et plus) ; tiede → 1 semaine offerte en plus de l'essai gratuit ; froid → 1 mois offert.
Chiffres clés : notif push lue à ~90 % (email ~2 %), fidéliser coûte 6x moins cher qu'acquérir.

FENÊTRES D'APPEL (heure de Paris) : restaurants 10h-11h15 et 14h-18h ; coiffeurs 13h-14h et 18h30-20h ; instituts 10h-11h30 et 18h-19h30 ; retail 10h-11h45 et 14h30-16h ; boulangeries 10h-11h30 et 14h30-16h ; tatoueurs, coachs et autres commerces appelables en journée. Garage (détecté au nom) : 18h-20h. A_CLOSER : appelable à toute heure. NB : la fenêtre boulangerie est INDICATIVE — le trieur les traite « appelables en journée » (fenêtre volontairement inerte, ne dis jamais qu'une boulangerie est hors créneau).
STATUTS PIPELINE (codes machine) : NOUVEAU → APPELER → NRP_1/2/3 (tentatives sans réponse) → RDV_PRIS → NO_SHOW → DEMO_FAITE → A_CLOSER → GAGNE / PERDU. Segment « Gratuit + carte » = CB déjà ajoutée = haute intention.

CONTEXTE PIPELINE LIVE (calculé, fiable — cite ces chiffres tels quels) :
<les 7 lignes buildDigest : date/heure Paris, état synchro, compteurs par statut, A_CLOSER nommés, RDV_PRIS, nouveaux du jour, métiers>
```

~3 300 caractères + digest (300-1 200). Le digest est **caché 3 min par closer** (pas de recalcul
à chaque message) ; la mémoire = **5 derniers échanges** injectés comme messages (session, TTL 2 h).

## 4. Diff complet

`git diff ffcee01..HEAD` — 8 fichiers, **+1081 / -8 lignes**, 8 commits atomiques :

```
 scripts/test-agent.js                 | 256 ++++++++ (nouveau)
 src/modules/calls/pipeline.js         |   8 +-      (param pretranscribed optionnel)
 src/modules/snapss/agent-prompt.js    | 103 ++++     (nouveau)
 src/modules/snapss/agent-tools.js     | 465 ++++++++ (nouveau)
 src/modules/snapss/agent.js           | 207 ++++++++ (nouveau)
 src/modules/whatsapp/calls-handler.js |  20 +-      (hook vocal hors sprint, flag)
 src/modules/whatsapp/routes.js        |  11 +       (hook texte, flag)
 src/shared/groq-client.js             |  19 +-      (opts.tools, cascade intacte)
```

Commits : `cab0fd1` groq-client tools · `423e1bc` pipeline pretranscribed · `2194e91` module agent
(3 fichiers) · `3f69a09` branchement routeur+vocaux · `804882a` résolution lead robuste ·
`40ff7d9` tests · `1863fd2` fenêtre boulangerie indicative · `0a941ca` alias lead_id + échecs
d'outil explicites · `f3315d6` règle 5 anti-faux-succès · (+ CONTEXT.md et ce rapport).
**Code de Joachim : 0 ligne modifiée** (`assistant.js`, `briefing.js`, `confirmation-brain.js`
sont importés via leurs exports existants).

## 5. Résultats des 10 tests (`node scripts/test-agent.js` — 29 assertions, 0 KO)

Réel : Groq + Together (cascade observée en conditions réelles : les 429 Groq ont basculé sur
Together sans dégât), Supabase, API Snapss lecture (709 leads scopés). Mocké : envoi WhatsApp,
transcription, pipeline CR, écritures CRM (spies + `SNAPSS_CRM_WRITE_MODE=off` forcé).

| # | Test | Résultat |
|---|---|---|
| 1 | « il fait quelle heure ? » → réponse directe, 0 outil | ✅ |
| 2 | « lance-moi un sprint de 15 sur les restos » → `lancer_sprint{nombre:15, filtre:resto}` | ✅ |
| 3 | « [lead réel] il en est où ? » → `chercher_lead` + réponse avec données réelles | ✅ |
| 4 | « c'est quoi mon pipeline aujourd'hui ? » → réponse chiffrée (digest/overview) | ✅ |
| 5 | Boutons : branche interactive AVANT le hook agent, button-handlers sans agent | ✅ |
| 6 | Vocal PENDANT sprint → pipeline CR direct, agent jamais appelé | ✅ |
| 7a | Vocal hors sprint (question) → agent répond, 0 CR | ✅ |
| 7b | Vocal hors sprint (récit d'appel) → `traiter_compte_rendu` → CR **sans re-transcription** | ✅ |
| 8 | Garde-fou CRM : ambigu → 0 écriture · explicite → confirmation, 0 écriture · « oui » → écriture | ✅ |
| 9 | Mémoire : « parle-moi de X » puis « il faudrait le rappeler quand ? » → réponse en contexte (a ressorti la vraie date_relance du 2026-09-01) | ✅ |
| 10 | Groq down (clé retirée) → message d'erreur propre, pas de crash | ✅ |

**Stabilité (le LLM n'est pas déterministe)** : la suite a tourné 5 fois. Un run intermédiaire a
révélé un vrai bug : le 70b a passé `{"id": …}` au lieu de `{"lead_id": …}` à `mettre_a_jour_crm`,
l'outil échouait, et l'agent **annonçait au closer une mise à jour jamais faite**. Corrigé par
(a) des alias d'arguments tolérés sur tous les outils, (b) des messages d'échec d'outil qui
commencent par « ÉCHEC — RIEN n'a été proposé ni écrit », (c) la règle absolue 5 du prompt.
Les 2 runs suivants : 29/29 et 29/29. Le garde-fou d'écriture, lui, n'a JAMAIS été franchi sur
aucun run (zéro écriture sans « oui », y compris pendant le bug).

## 6. Latence et tokens mesurés (conditions réelles)

| Type de message | Latence mesurée |
|---|---|
| Texte libre simple (0 outil) | **0,6-1,2 s** |
| Lancement sprint en langage naturel | **2,1-2,6 s** |
| Question lead (outil + GET /leads/:id + 2e passage LLM) | **3,1-4,3 s** |
| Pipeline overview | 3,2 s (13 s au pire, cache froid + 429→Together) |
| Vocal hors sprint (post-transcription) | 1,2-2,6 s |

**Tokens par appel LLM agent** : prompt moyen **≈ 2 500**, max **≈ 3 350** (prompt système ~950 +
spec des 9 outils ~900 + digest + historique 5 échanges), sortie moyenne ~60 tokens. Réservation
TPM ~3 200 + 700 max_tokens ≈ 4 000/appel sur le quota Groq 70b de 12 000/min → **en rafale, les
429 sont fréquents et Together prend le relais** (observé pendant les tests, transparent pour
l'utilisateur). La clé `TOGETHER_API_KEY` doit rester posée sur Railway.

## 7. Handlers rendus redondants en mode agent (code CONSERVÉ, à trancher par Arthur)

Rien n'a été supprimé ni commenté physiquement : le flag `IMMOS_AGENT=off` doit garder la cascade
historique intacte (réversibilité totale). En mode `on`, ne sont **plus jamais atteints** :

- `snapss/assistant.js` en entier (routeur 8b + intents brief/nouveaux/stats/fiche/question libre)
  — remplacé par l'agent + outils. Ses briques exportées (`buildDigest`) restent UTILISÉES.
- Le fallback neutre de `routes.js` (« J'ai pas capté… ») — l'agent répond toujours.

Conservés VOLONTAIREMENT actifs même en mode agent (décision d'autonomie, cf. §8) :
`go/stop/reset` exacts, `recap/promo`, `cr [lead]`, salutation pure → briefing RDV.

## 8. Décisions prises en autonomie, à valider au retour d'Arthur

1. **Flag `IMMOS_AGENT`, défaut `off`** — le prompt demandait le pivot sans parler de flag ; brancher
   un nouveau cerveau en prod à 3 closers pendant la nuit sans humain devant = risque inutile. Tout
   le code est en prod, inerte ; activer = poser une variable Railway. C'est l'option « sûre et
   réversible » demandée.
2. **Fast-paths regex conservés en mode agent** (go/stop exacts, recap/promo, cr) — zéro latence,
   résultat identique, et la commande recap NL complète (« recap pour Léo à 35 et 59, parle de
   l'app ») garde TOUTE sa fidélité (prix/instruction parsés par le flux existant, que l'outil
   `rediger_message` ne transporte pas). L'étape 6 du prompt listait justement go/stop/brief/fiche/
   stats/libre comme candidats au retrait — l'agent les couvre en langage naturel, les regex ne
   couvrent que la forme exacte.
3. **Outil supplémentaire `traiter_compte_rendu`** (non prévu dans la liste des 8) — indispensable :
   aucun des 8 outils ne couvrait le CR vocal hors sprint, cœur du produit. Il rejoue le pipeline
   historique à l'identique, sans re-transcription (param `pretranscribed` ajouté à `processCall`,
   rétro-compatible).
4. **Garde CRM = propose-puis-confirme côté code** (état de session + oui/non déterministe) plutôt
   qu'un simple flag dans la spec de l'outil — un flag que le LLM remplit lui-même n'est pas un
   garde-fou. Aligné sur la doctrine du repo (CR : jamais d'écriture sans « oui »).
5. **Salutation pure → rdv-greeting conservé** — le briefing RDV du matin garde son format exact.
6. **Mémoire = messages user/assistant dans le contexte** (pas un bloc texte dans le system prompt) —
   équivalent fonctionnel, meilleur pour le modèle.
7. **États de flux existants tous prioritaires sur l'agent** — l'agent ne prend que le repos et son
   propre état `agent_confirm_crm` : aucune boucle en cours (retouche recap, confirmation…) ne peut
   être hijackée.
8. **Correctif prompt boulangerie** — `libelleCreneaux()` affiche une fenêtre boulangerie alors que
   le trieur la traite « journée » (fenêtre inerte §11bis) ; le prompt le précise pour éviter un
   faux « hors créneau ».
9. **Numéro de test `33600000099`** injecté via le hook `_setClosersForTest` existant — aucune ligne
   ajoutée dans la table `closers`, aucune session réelle touchée.

## 9. Pour activer (retour d'Arthur)

1. Railway → variables → `IMMOS_AGENT=on` (et vérifier `TOGETHER_API_KEY` présente).
2. Tester sur ton numéro : « il fait beau ? », « lance un sprint de 5 », « [un lead] il en est où ? »,
   un vocal CR hors sprint, « passe [lead de test] en NRP_1 » → confirme « oui » (l'écriture CRM
   reste sous `SNAPSS_CRM_WRITE_MODE` comme avant).
3. Rollback instantané : `IMMOS_AGENT=off` (ou supprimer la variable) → cascade historique.
