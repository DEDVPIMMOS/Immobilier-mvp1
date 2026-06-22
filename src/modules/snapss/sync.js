/**
 * snapss/sync.js — Synchronise les leads Snapss (GET /leads) vers NOTRE table prospects.
 * LECTURE SEULE côté Snapss. Écriture uniquement dans notre Supabase.
 * Idempotent (upsert sur snapss_id), conçu pour appel manuel ET cron quotidien.
 * Voir CONTEXT.md §2 (prospect_id), §3 (enums), §6 (schéma).
 */

const { supabase } = require('../../shared/supabase');
const { getLeads } = require('./client');
const errorLog = require('../../shared/error-logger');

/**
 * Mappe un lead API Snapss vers une ligne de la table prospects.
 * Mapping (cf. CONTEXT §3/§4) :
 *   lead.id         -> snapss_id   (clé de sync, UNIQUE, futur prospect_id)
 *   lead.entreprise -> nom_entreprise   (réutilise la colonne existante, pas de doublon)
 *   lead.nom        -> nom_contact
 *   lead.email      -> email
 *   lead.telephone  -> telephone   (colonne existante)
 *   lead.secteur    -> secteur     (colonne existante)
 *   lead.statut     -> statut
 *   lead.segment    -> segment
 *   lead.metier     -> metier
 * NB: frustrations absent de GET /leads (seulement dans GET /leads/:id) -> non rempli ici.
 * Les colonnes legacy (siret, ca_estime, anciennete_ans, locam_eligible) ne sont PAS touchées.
 */
function mapLeadToProspect(lead) {
  return {
    snapss_id: lead.id,
    nom_entreprise: lead.entreprise ?? null,
    nom_contact: lead.nom ?? null,
    email: lead.email ?? null,
    telephone: lead.telephone ?? null,
    secteur: lead.secteur ?? null,
    statut: lead.statut ?? null,
    segment: lead.segment ?? null,
    metier: lead.metier ?? null,
    updated_at: new Date().toISOString(),
  };
}

/**
 * Pull GET /leads -> upsert dans prospects sur snapss_id.
 * @returns {Promise<{total:number, created:number, updated:number, skipped:number}>}
 */
async function syncLeads() {
  if (!supabase) throw new Error('SYNC_UNAVAILABLE: Supabase non configuré');

  const leads = await getLeads();
  console.log(`[snapss/sync] ${leads.length} leads reçus de l'API`);

  // On ne garde que les leads ayant un id exploitable (clé de sync).
  const rows = leads.filter((l) => l && l.id).map(mapLeadToProspect);
  const skipped = leads.length - rows.length;
  if (rows.length === 0) {
    console.warn('[snapss/sync] aucun lead avec id — rien à upsert');
    return { total: leads.length, created: 0, updated: 0, skipped };
  }

  // Compte created vs updated : on lit les snapss_id déjà connus avant l'upsert.
  const { data: existing, error: selErr } = await supabase
    .from('prospects')
    .select('snapss_id')
    .not('snapss_id', 'is', null);
  if (selErr) throw new Error(`SYNC_SELECT_FAILED: ${selErr.message}`);
  const known = new Set((existing || []).map((r) => r.snapss_id));

  const { error: upErr } = await supabase
    .from('prospects')
    .upsert(rows, { onConflict: 'snapss_id' });
  if (upErr) {
    errorLog.log('snapss-sync', upErr);
    throw new Error(`SYNC_UPSERT_FAILED: ${upErr.message}`);
  }

  const created = rows.filter((r) => !known.has(r.snapss_id)).length;
  const updated = rows.length - created;
  console.log(`[snapss/sync] OK — ${created} créés, ${updated} mis à jour, ${skipped} ignorés (sans id)`);
  return { total: leads.length, created, updated, skipped };
}

module.exports = { syncLeads, mapLeadToProspect };
