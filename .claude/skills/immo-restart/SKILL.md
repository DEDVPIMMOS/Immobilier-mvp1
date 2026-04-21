# /restart — Redémarrer le serveur

Kill le processus sur le port 3000 et relance node server.js.

## Déclenchement
Quand l'utilisateur dit : "restart", "relance", "redémarre", "reload server"

## Procédure

```bash
cd "/Users/joachim/immoilier mvp 1" && kill $(lsof -ti:3000) 2>/dev/null; node server.js &
```

Puis vérifier que le serveur répond :
```bash
sleep 2 && curl -s http://localhost:3000/api/health
```

Si status: "ok" → "Serveur redémarré OK"
Si autre → afficher l'erreur du démarrage
