# SNAPSS — Assistant personnel CRM closing (WhatsApp, compte Joachim)

Assistant conversationnel branché sur le CRM affilié SNAPSS (cartes de fidélité).
Répond sur WhatsApp aux questions closing : plan d'appels, nouveaux leads, stats,
fiches, questions libres. Synchro API SNAPSS → Supabase avant CHAQUE réponse.

## Fichiers
| Fichier | Rôle |
|---------|------|
| assistant.js | Entrée `tryHandleSnapssMessage(from, text, msgId)` — routage (regex → LLM 8b) + résolveurs (plan/nouveaux/stats/fiche/aide/libre 70b ancré) |
| briefing.js | Mécanique pure : buildPlan (créneaux par métier, heure Paris), formats condensé/détaillé, runSyncSafe, lecture paginée |
| sync.js | GET /leads SNAPSS → UPSERT `prospects` (ON CONFLICT snapss_id) + snapshot d'IDs vivants |

## Branchement
`whatsapp/routes.js` (~l.484) : hook AVANT `tryHandleByRules`, UNIQUEMENT en session
idle. Tout message non-snapss retourne `false` → pipeline immo intact.

## Anti-faux-signaux (INVARIANTS — ne jamais casser)
1. **`updated_at` BANNI** de tout tri/label/détection : réécrit en bloc par chaque
   synchro (prouvé : 432/433 lignes même minute). Seul `created_at` (stable) sert
   de repère temporel. "Nouveau lead" = `created_at` ≥ baseline.
2. **Périmètre = snapshot d'IDs de la dernière synchro OK** (`sync.getLiveSnapshot()`).
   La table `prospects` est PARTAGÉE (autre compte affilié + leads supprimés côté
   SNAPSS y laissent ~433 lignes fantômes). Sans ce filtre : chiffres faux.
   Jamais de DELETE (cohabitation avec l'autre compte).
3. **Heures de RDV jamais devinées** — pas fiables en base → "tes notes CRM".
4. Synchro KO → bandeau ⚠️ explicite, jamais de réponse silencieusement périmée.
5. Le LLM ne produit JAMAIS un chiffre : réponses libres ancrées sur digest JS.

## Session (sessions_whatsapp.data)
- `snapssLastCheck` : baseline "depuis ton dernier point" — horodaté APRÈS la
  synchro, persisté via `saveSession()` (getSession ne persiste RIEN tout seul).
- `snapssWindow` : fenêtre du dernier plan (pour « détail »).

## Env (Railway + .env local)
- `SNAPSS_CRM_BASE_URL` = https://cms-api.snapss.io/snapss-crm/api/partner/v1
- `SNAPSS_CRM_API_KEY` (fallback legacy `SNAPSS_TOKEN`) — token affilié ~7j,
  401/403 → régénérer sur le portail affilié puis `railway variables set`.

## API SNAPSS (rétro-ingéniérée)
- GET /leads → array direct, PAS de pagination (368 leads = snapshot complet).
- Champs : id, nom, email, telephone, entreprise, secteur, statut, createdAt,
  segment, metier, paymentPending.
- Statuts = les nôtres à l'identique (NOUVEAU…NO_SHOW). Segment "Gratuit + carte"
  = CB déjà renseignée = haute intention (💳).

## Créneaux d'appel — SOURCE UNIQUE (§11bis)
Définis dans `src/data/snapss-catalog.js` → `creneauxAppel` (numérique, minutes/Paris).
Lus par le trieur ET par briefing/assistant (vue dérivée `SLOTS_BY_METIER`/`SLOTS_DEFAULT`) —
aucune valeur en dur ici. Valeurs : restaurant 10h-11h15 + 14h-18h · coiffeur 13h-14h +
18h30-20h · institut 10h-11h30 + 18h-19h30 · retail 10h-11h45 + 14h30-16h · tatoueur,
coach, autre, null = appelable en journée (le plan les affiche dans la bande 9h-18h ;
le trieur ne les descend jamais). boulangerie définie mais INERTE (pas un metier réel).
garage = détecté par NOM d'entreprise (`creneauxPourLead`, regex garage/auto/pneu/mécan)
sur les leads autre/null → créneau 18h-20h (metier réel prioritaire, 0 faux positif/554).
Priorité du PLAN (briefing) : A_CLOSER > RDV_PRIS > NRP_3 > NRP_2 > NRP_1 > APPELER > NOUVEAU.
GAGNE/PERDU/NO_SHOW jamais dans le plan.
Trieur (tunnel) : un lead HORS de sa fenêtre est EXCLU de la file (on ne rétrograde plus) tant
qu'il n'est pas dans son créneau — A_CLOSER et métiers journée restent (toujours « en fenêtre »).
Rang statut du trieur : A_CLOSER > NOUVEAU > NO_SHOW > NRP_1 > NRP_2 > APPELER > NRP_3
(NO_SHOW = rdv raté, plus chaud qu'un froid → juste après NOUVEAU, devant APPELER et les NRP ;
il ne bypasse PAS la fenêtre). RDV_PRIS dû LE JOUR MÊME (fenêtre ±30 min) → interruption en tête.
RDV RATÉ (validé Arthur 2026-08-06, `classerRdvPris`) : un RDV_PRIS horodaté dont l'heure est passée
n'est PLUS épinglé en tête à vie. Le jour même passé de +30 min = trop frais (Arthur reprogramme) →
absent. Dès le LENDEMAIN, il ressort UNIQUEMENT dans la fenêtre ±30 min autour de l'heure du RDV
original (là où le prospect est dispo), en base au rang RDV_RATE_RANK 0.8 (après A_CLOSER, avant
NOUVEAU — jamais en interruption), et respecte la garde « déjà appelé aujourd'hui ». Carte sprint :
« ⏰ RDV raté (était prévu le JJ/MM à Hh) » (`fmtRdvRateJour`).

## Commandes utilisateur
brief · brief jusqu'à 16h · j'ai 2h · détail · nouveaux · stats · fiche [nom] ·
aide · questions libres ("mon boss m'a rajouté des leads ?", "on en est où sur
les coiffeurs ?").
