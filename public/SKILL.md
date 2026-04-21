# Skill — Travailler dans le frontend

## Charte graphique (obligatoire)
| Élément | Valeur |
|---------|--------|
| Fond | #0B0D10 |
| Cards | rgba(235,230,220,0.04) + backdrop-filter: blur(20px) |
| Accent | #C9B88C |
| Texte | #EBE6DC |
| Texte secondaire | rgba(235,230,220,0.6) |
| Bordures | rgba(235,230,220,0.12) |
| Succès | #10B981 | Warning | #F59E0B | Erreur | #EF4444 |
| Font titres | Cormorant Garamond |
| Font body | DM Sans |
| Border-radius | cards 24px, boutons 20px, inputs 12px |

## Conventions JS par fichier
var + function(){} : upload, biens, actions, dossier-ab, bien, job
const/let + arrows : dashboard-frontend, seed-demo, import

## Règles obligatoires
- escHtml() sur TOUTE donnée utilisateur avant innerHTML
- Gérer le cas "aucune donnée" (message vide propre, pas un crash)
- Responsive mobile-first
- Vanilla JS uniquement, pas de framework
- Ne touche JAMAIS aux fichiers dans src/

## Fonction d'escape (copier si absente dans la page)
```js
var escHtml = function(str) {
  if (!str) return '';
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
};
```

## Auth header
fetch(url, { headers: { 'Authorization': 'Bearer ' + localStorage.getItem('auth_token') } })
