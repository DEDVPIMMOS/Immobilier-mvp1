# Rapport — session autonome 2026-07-27 (soir) : matching flexible + bouton Lien

> Arthur absent, session en autonomie complète. 2 tâches livrées, 2 commits poussés sur
> `origin/mvp2` uniquement (= déploiement Railway, IMMOS_AGENT=on actif en prod).
> Décisions autonomes listées en fin de rapport.

-----

## Tâche 1 — matching flexible + désambiguïsation par boutons

**Commit `c9affcd`** — 13 fichiers, +929/-122.

### Diff exact

| Fichier | +/- | Quoi |
|---|---|---|
| `src/modules/snapss/match-text.js` | **+127 (nouveau)** | SOURCE UNIQUE de la comparaison de noms : normalisation agressive + Levenshtein + niveaux `exact/subset/fuzzy/superset/partial` |
| `src/modules/snapss/disambiguation.js` | **+228 (nouveau)** | Boutons 2-3 candidats / liste numérotée 4+, reprise d'action, jeton anti-bouton-périmé, état `agent_disambiguate` |
| `src/modules/snapss/matching.js` | +46/-37 | `classerCandidats` (pur, exporté), drapeau `approx`, ancienne logique sous-chaîne remplacée |
| `src/modules/snapss/redaction-command.js` | +28/-59 | `matchLevel` délégué à match-text (levenshtein/tokenMatchesAny locaux supprimés), boutons si 2-3 candidats, **fix `.select()` nu → lecture paginée**, `agent_disambiguate` dans REMPLACABLES |
| `src/modules/snapss/agent-tools.js` | +48/-10 | `chercher_lead`/`fiche_lead`/`mettre_a_jour_crm` ambigus → désambiguïsation terminale ; `approx` → statut `propose` ; exports pour la reprise |
| `src/modules/snapss/agent.js` | +16/-2 | `userText` porté aux outils + `resumeAgentWithFiche` (reprise du conseil avec la fiche du lead choisi) |
| `src/modules/whatsapp/calls-handler.js` | +7/-3 | 2 sites d'envoi de confirmation → `sendConfirmationLead` (boutons si 2-3) |
| `src/modules/whatsapp/button-handlers.js` | +1 | préfixe `agdis_` routé |
| `src/modules/whatsapp/routes.js` | +7 | état `agent_disambiguate` intercepté avant l'agent |
| `scripts/test-matching-flou.js` | +352 (nouveau) | 57 assertions + mesure live |
| `scripts/test-redaction-command.js` / `test-redaction-preempt.js` | +35/-11 | réparation de tests cassés PRÉEXISTANTS (voir décisions) |
| `CONTEXT.md` | +34 | §15 |

### Ce qui change pour Arthur

- **Normalisation** : minuscule, accents, apostrophes/tirets/points/virgules, `& ≡ and ≡ et`,
  mots vides (`le la les de du des l' d' chez`) supprimés, **ordre des mots libre**.
  → « Food & Shop » ≡ « Food and Shop » ≡ « food shop » (exact).
- **Typos** : Levenshtein 1 faute (mots ≤ 4 lettres) / 2 (au-delà) ; mots de 1-2 lettres =
  égalité stricte. Tout match par typo est marqué **approximatif** → proposé, jamais silencieux
  (« Artur » → « Arthur » = approximatif).
- **Désambiguïsation** : 2-3 résultats → **boutons WhatsApp** (1 bouton = `entreprise (contact)`),
  4+ → liste numérotée. Le clic (ou le numéro) **reprend l'action en cours** avec le lead choisi :
  CR vocal (liaison + CRM), rédaction recap/promo, fiche, conseil (l'agent est relancé avec la
  question d'origine + la fiche du choix), proposition CRM (toujours re-confirmée oui/non).
  Un jeton dans l'id du bouton rend les vieilles listes inoffensives.

### Résultats de tests

- `node scripts/test-matching-flou.js --live` : **57/57 assertions**.
- Non-régression : `test-multi-closer` 26/26 · `test-cr-libre` 18/18 · `test-tunnel-autre` 28/28 ·
  `test-redaction-command --resolve-only` OK (réel) · `test-redaction-preempt` OK (réel, Groq) ·
  **`test-agent.js` 29/29 en réel** (Groq 429 → Together fallback à chaque appel, cascade OK).

### Taux de match mesuré (VRAIE base, 1480 prospects, 20 recherches représentatives)

Panel déterministe : 5 leads réels à nom multi-mots × 4 variantes (nom exact, mots inversés,
faute de frappe, nom partiel). « Avant » = ancienne logique sous-chaîne compacte reproduite
à l'identique ; « après » = `classerCandidats`.

| Variante | Avant | Après |
|---|---|---|
| Nom exact (contrôle) | 5/5 | 5/5 |
| Mots inversés | **0/5** | **5/5** |
| Faute de frappe | **2/5** | **5/5** (marqués approximatifs) |
| Nom partiel | 5/5 | 5/5 |
| **TOTAL** | **12/20 (60 %)** | **20/20 (100 %)** |

Cas réels signalés, vérifiés en plus des 20 : « Food & Shop » ↔ « Food and shop » → match ;
« Artur Savershyan » (typo du contact réel) → match approximatif ; « dabns » → rien, pas de crash.

### Bug réel trouvé et corrigé au passage

`redaction-command.resolveLead` lisait `prospects` avec un `.select()` **nu plafonné à 1000
lignes** par PostgREST (table à 1480) — le même bug que celui corrigé dans `matching.js` le
matin (§14.6). Concrètement : « Food and shop » était **invisible du flux recap/promo** quel
que soit le matcher. Corrigé via le lecteur paginé `fetchProspectRows` (code de Joachim,
importé, jamais modifié).

-----

## Tâche 2 — bouton Lien dans le sprint

**Commit `c2cbf8e`** — 10 fichiers, +391/-16.

### Diff exact

| Fichier | +/- | Quoi |
|---|---|---|
| `src/data/snapss-links.js` | **+51 (nouveau)** | SOURCE UNIQUE des liens (rien en dur dans tunnel.js) : essai 7j, accès direct, 7 liens Stripe, code SNAPSS100. 10 lignes pile (limite Meta), contraintes de longueur respectées à la source |
| `src/modules/snapss/liens.js` | **+74 (nouveau)** | liste interactive, commande texte « lien », handler list_reply, repli texte si l'API liste échoue |
| `src/modules/whatsapp/client.js` | +38/-1 | `sendListMessage` (interactive type **"list"** ≠ "button") |
| `src/modules/snapss/tunnel.js` | +21/-6 | sous-menu Autre : **Passer / Perdu / 🔗 Lien** (handler `retour` conservé pour les vieux messages) ; clic Lien = zéro effet sur le sprint |
| `src/modules/whatsapp/routes.js` | +16 | handler **list_reply** + commande texte « lien »/« liens » routée AVANT le tunnel |
| `src/modules/snapss/agent-prompt.js` | +13 | bloc LIENS SNAPSS dans le prompt système |
| `src/modules/snapss/agent-tools.js` | +1/-1 | description de `rediger_message` durcie (exclusion des demandes de lien) |
| `scripts/test-lien.js` | +118 (nouveau) | 30 assertions |
| `scripts/test-tunnel-autre.js` | +35/-8 | sous-menu Lien + cas G |
| `CONTEXT.md` | +24 | §15 tâche 2 |

### Comportement livré

- Clic **Autre** → Passer / Perdu / **Lien**. Clic **Lien** → message liste (« Choisir un lien »)
  avec 3 sections : Accès Lite (préféré) · Paiement Stripe · Code promo.
- Sélection d'une ligne → le bot renvoie **UNIQUEMENT l'URL (ou `SNAPSS100`) brute**, prête à
  copier-coller. Le sprint ne bouge pas : lead courant identique, compteurs intacts, un
  « Répondu » armé reste armé — Répondu/NRP/Autre restent cliquables au-dessus.
- **Hors sprint** : commande texte « lien »/« liens » (routée avant le tunnel : marche aussi
  pendant une attente de vocal) et, en texte libre via l'agent, « c'est quoi le lien essai 7j »
  → l'URL seule.

### Résultats de tests

- `node scripts/test-lien.js` : **30/30** (dont : les 10 valeurs sont EXACTEMENT celles du brief ;
  chaque list_reply renvoie la valeur brute seule ; « c'est quoi le lien essai 7j » n'est PAS
  capté par la commande texte — réservé à l'agent).
- `node scripts/test-tunnel-autre.js` : **38/38** (sous-menu Passer/Perdu/Lien, Perdu/Passer
  inchangés, Retour legacy fonctionne encore, Lien = zéro écriture/zéro avancée, marche aussi
  sur un vieux message après la fin du sprint).
- Suites tunnel re-passées : `test-tunnel-stop` / `gagne` / `noshow` / `frustrations` → exit 0.
- **Vérifié en réel (Groq/Together)** : « c'est quoi le lien essai 7j ? » →
  `https://snapss.io/fr/lite?offre` seul · « envoie-moi le lien pour 59€ » →
  `https://buy.stripe.com/bJe14o2kY4yyaWUagWds402` seul.

-----

## Décisions prises en autonomie (à valider)

1. **Priorité des niveaux de match** : un match flou **complet** (tous les mots retrouvés à 1-2
   fautes près) prime sur un nom court inclus dans la saisie (« 3D Suana Club » ne doit pas être
   volé par un lead « Club »). Sans ça, la mesure plafonnait à 18/20.
2. **Mots de 1-2 lettres : égalité stricte** (pas de tolérance Levenshtein) — une « faute » sur
   2 lettres matcherait la moitié de la base. Le brief disait « ≤ 4 lettres → 1 faute » ; appliqué
   dès 3 lettres seulement.
3. **Texte libre pendant une désambiguïsation agent** : ni numéro ni « non » → la question est
   abandonnée et le message suit son cours normal (même philosophie que `agent_confirm_crm`),
   plutôt que de piéger Arthur dans un état qui exige un numéro.
4. **Reprise « conseil » après choix** : l'agent est relancé avec la question d'origine + la
   fiche du lead choisi injectée en contexte (déterministe, pas de 2e recherche par nom).
5. **Deux tests réparés** (`test-redaction-command`, `test-redaction-preempt`) : cassés
   PRÉEXISTANTS depuis multi-closer 13/07 (snapshot jamais amorcé / closer de test non seedé),
   pas par cette session — vérifié : l'échec se produit en amont de tout code modifié.
   `test-redaction-preempt` accepte désormais aussi la résolution exacte directe (le nouveau
   matching résout « Le Fauteuil » en exact → brouillon immédiat, ce qui est le but).
6. **« Retour » du sous-menu supprimé** (remplacé par Lien, demandé par le brief) mais le
   **handler `tunnel_retour_` est conservé** : les anciens messages encore affichés dans le chat
   gardent un bouton Retour cliquable.
7. **Bouton Lien insensible aux gardes du sprint** : cliquable même sur une vieille carte ou
   après la fin du sprint (les liens ne dépendent pas du lead) — au lieu du « bouton périmé ».
8. **Repli texte** si l'envoi du message liste échoue côté Meta : la liste part en texte simple,
   jamais bloqué.
9. **Anti-dérive tool-call** : « c'est quoi le lien essai 7j » partait sur `rediger_message`
   malgré une règle dans le prompt système → l'exclusion a été mise dans la **description de
   l'outil** `rediger_message`, ce qui a réglé le cas (leçon : la description de l'outil pèse
   plus que le prompt pour le choix d'outil du 70b).
10. **Pas de message WhatsApp réel envoyé** pendant la session (Arthur absent) : tous les envois
    testés via mocks + chemins agent en réel sans envoi. À vérifier sur téléphone au retour :
    rendu de la liste interactive (1er vrai `sendListMessage` en prod) et rendu des boutons de
    désambiguïsation.

## Limites connues

- La désambiguïsation par boutons pendant le flux CR répond aussi aux réponses texte (numéro,
  « non ») comme avant — mais un **vocal** pendant `agent_disambiguate` n'est pas interprété
  comme un choix (il part à l'agent ; la question reste valable 10 min).
- `sendListMessage` n'a jamais été envoyé à un vrai téléphone (aucun envoi possible sans
  destinataire pendant la session) — le format respecte la doc Meta (10 lignes max, titres ≤ 24,
  descriptions ≤ 72), à confirmer visuellement au premier usage.
- Groq répond 429 sur quasi tous les appels agent en ce moment ; Together prend le relais
  systématiquement (latence +~1 s, aucun échec observé).
