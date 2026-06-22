#!/usr/bin/env node
/**
 * scripts/sync-snapss.js — Déclenche manuellement la synchro leads Snapss → prospects.
 * Usage : npm run sync:snapss   (ou: node scripts/sync-snapss.js)
 * Lecture seule côté Snapss, écriture uniquement dans notre Supabase.
 * Nécessite en env : SNAPSS_CRM_BASE_URL, SNAPSS_CRM_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
 */
require('dotenv').config();

const { syncLeads } = require('../src/modules/snapss');

(async () => {
  try {
    console.log('[sync-snapss] démarrage…');
    const res = await syncLeads();
    console.log('[sync-snapss] terminé:', JSON.stringify(res));
    process.exit(0);
  } catch (err) {
    console.error('[sync-snapss] ÉCHEC:', err.message);
    process.exit(1);
  }
})();
