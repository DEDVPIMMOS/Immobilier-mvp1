# /deploy — Commit + Push vers Railway

Workflow : commit local → push origin mvp2 → Railway auto-deploy.

## Déclenchement
Quand l'utilisateur dit : "deploy", "push", "envoie", "mets en ligne"

## Procédure

1. **Vérifier les changements** :
```bash
cd "/Users/joachim/immoilier mvp 1" && git status && git diff --stat
```

2. **Pull les changements distants** :
```bash
git pull origin mvp2
```

3. **Vérifier que le serveur démarre** :
```bash
node -e "require('./src/routes/index'); console.log('OK'); process.exit(0);"
```

4. **Commit** (demander un message ou en générer un basé sur les diffs) :
```bash
git add [fichiers modifiés] && git commit -m "type: description"
```

5. **Push** :
```bash
git push origin mvp2
```

6. Confirmer avec le hash du commit. Railway auto-deploy depuis mvp2.

## IMPORTANT
- JAMAIS inclure `.env` dans le commit
- JAMAIS push sur `main` — toujours `mvp2`
- Si conflit : résoudre manuellement, ne pas force push
- Après push → vérifier Railway Deployments dans les 2-3 minutes
