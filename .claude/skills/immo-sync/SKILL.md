# /sync — Synchroniser avec le remote

Pull les derniers changements depuis origin mvp2.

## Déclenchement
Quand l'utilisateur dit : "sync", "synchronise", "pull"

## Procédure

```bash
cd "/Users/joachim/immoilier mvp 1" && git pull origin mvp2
```

Si conflits : résoudre manuellement, ne pas écraser.

Après sync, vérifier :
```bash
node -e "require('./src/routes/index'); console.log('OK'); process.exit(0);"
```
