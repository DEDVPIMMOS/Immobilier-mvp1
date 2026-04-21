# Supabase Security Check

Vérifie le fichier ou la fonction actuellement ouverte pour :

1. **RLS** : chaque table interrogée a-t-elle des policies RLS actives ?
2. **Clés exposées** : aucune `service_role` key dans le code client
3. **SQL injection** : utilisation de requêtes paramétrées, pas de string concat
4. **Auth** : les routes sensibles vérifient-elles session/user avant d'agir ?
5. **Erreurs** : les erreurs Supabase sont-elles catchées et loguées proprement ?

Liste les problèmes trouvés par ordre de criticité (🔴 critique, 🟡 attention, 🟢 ok).
