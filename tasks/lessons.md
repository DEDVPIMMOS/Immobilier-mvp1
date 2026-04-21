# Lessons — Immoilier pea

## 2026-03-01

### Faux IDs frontend quand données DB incomplètes
**Contexte** : jobs.bien_id souvent NULL après upload sans liaison bien.
**Erreur** : Générer `'bien-' + adresse` comme ID puis l'envoyer à une route qui attend un UUID Supabase.
**Règle** : Avant de construire un lien vers une route `:id`, vérifier que l'ID est un UUID valide (`/^[0-9a-f-]{36}$/i`). Sinon : soit afficher sans lien, soit gérer le fallback côté renderDossier.

### Toujours vérifier quelle table est réellement interrogée
**Contexte** : `/api/mvp2/acquereurs` interrogeait `acquereurs` directement (pas `v_dossiers_ab`) — les champs retournés différaient de ce qu'attendait le frontend.
**Règle** : Avant de brancher un frontend sur une route, curl la route et lire le JSON pour confirmer les noms de champs exacts.

### VIEW vs TABLE — `dossiers_ab`
**Contexte** : La migration définit `dossiers_ab` comme une VIEW (avec `intention_score` jointé depuis `acquereurs`). En pratique, la DB a une TABLE `dossiers_ab` sans `intention_score`. Les routes qui utilisaient `.order('intention_score', ...)` sur `dossiers_ab` crashaient.
**Règle** : Quand une route crash sur `column X does not exist`, vérifier si la table est une VIEW ou une TABLE, et si la colonne vient d'une autre table. Corriger en interrogeant directement la table source.

### Routes perdues entre sessions
**Contexte** : La route `/api/mvp2/biens` avait été ajoutée à `server.js` mais a disparu entre sessions (probablement git reset ou worktree switch).
**Règle** : Après avoir ajouté une route, grep immédiatement pour confirmer qu'elle est bien dans le fichier. Tester avec curl avant de marquer done.
