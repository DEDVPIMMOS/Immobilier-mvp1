---
name: ops-supabase
description: Requêtes et migrations Supabase. Utilise ce skill quand on te demande une query SQL, un changement de schéma, une migration, un problème de base de données, ou une erreur Supabase.
---

# Requêtes et migrations Supabase

## Query patterns
- SELECT un : .maybeSingle() — JAMAIS .single() (crash si 0 résultats)
- SELECT liste : .order('created_at', { ascending: false })
- Pagination : .range(offset, offset + limit - 1)
- JOIN : .select('*, table_liee(*)')
- Upsert : .upsert(data, { onConflict: 'colonne_unique' })
- Après INSERT : .select('id').single() pour récupérer l'ID

## Erreurs courantes
- 23505 : violation contrainte unique (doublon) → catch et skip
- 42883 : opérateur inexistant → souvent .like() sur UUID → utiliser .eq()
- PGRST204 : colonne inexistante dans le schéma cache → la colonne n'existe pas en base

## Migrations
- Fichier : db/migrations/NNN-description.sql
- Commentaire en haut : "-- À exécuter dans Supabase SQL Editor"
- Ne JAMAIS exécuter automatiquement — créer le fichier et laisser l'humain exécuter

## Tables principales
jobs, acquereurs, biens, dossiers_ab (AVEC s), timeline_events, actions_suivi, agents

## Piège mortel
dossier_ab (sans s) ≠ dossiers_ab (avec s) — TOUJOURS utiliser dossiers_ab
