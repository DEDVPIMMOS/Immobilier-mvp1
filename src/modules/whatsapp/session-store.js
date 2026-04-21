/**
 * src/modules/whatsapp/session-store.js
 * Persistance des sessions WhatsApp dans Supabase
 * Table : sessions_whatsapp (phone PK, state, data jsonb, updated_at)
 */

const { supabase } = require('../../shared/supabase');
const errorLogger = require('../../shared/error-logger');

const TTL_MS = 2 * 60 * 60 * 1000; // 2h — session expirée = état idle
const CLEANUP_TTL_MS = 24 * 60 * 60 * 1000; // 24h — suppression DB des sessions inactives
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // 1h

/**
 * Supprime les sessions inactives depuis plus de 24h.
 */
async function cleanupExpiredSessions() {
  if (!supabase) return;
  try {
    const cutoff = new Date(Date.now() - CLEANUP_TTL_MS).toISOString();
    await supabase.from('sessions_whatsapp').delete().lt('updated_at', cutoff);
  } catch (err) {
    errorLogger.log('[SESSION-STORE]', err instanceof Error ? err : new Error(String(err)));
    console.error('[SESSION-STORE] ✗ cleanup:', err.message);
  }
}

setInterval(cleanupExpiredSessions, CLEANUP_INTERVAL_MS);

/**
 * Charge une session depuis Supabase. Retourne { state: 'idle' } si absente ou expirée.
 */
async function getSession(phone) {
  if (!supabase) return { state: 'idle' };
  try {
    const { data } = await supabase
      .from('sessions_whatsapp')
      .select('state, data, updated_at')
      .eq('phone', phone)
      .limit(1);
    const row = data?.[0];
    if (!row) return { state: 'idle' };
    if (Date.now() - new Date(row.updated_at).getTime() > TTL_MS) return { state: 'idle' };
    return { state: row.state || 'idle', ...(row.data || {}) };
  } catch {
    return { state: 'idle' };
  }
}

/**
 * Persiste la session dans Supabase (UPSERT).
 */
async function saveSession(phone, sessionObj) {
  if (!supabase) return;
  try {
    const { state, ...data } = sessionObj;
    await supabase.from('sessions_whatsapp').upsert(
      { phone, state: state || 'idle', data, updated_at: new Date().toISOString() },
      { onConflict: 'phone' },
    );
  } catch (err) {
    errorLogger.log('[SESSION-STORE]', err instanceof Error ? err : new Error(String(err)));
    console.error('[SESSION-STORE] ✗ saveSession:', err.message);
  }
}

/**
 * Supprime une session (fin de flow, logout).
 */
async function clearSession(phone) {
  if (!supabase) return;
  try {
    await supabase.from('sessions_whatsapp').delete().eq('phone', phone);
  } catch (err) {
    errorLogger.log('[SESSION-STORE]', err instanceof Error ? err : new Error(String(err)));
    console.error('[SESSION-STORE] ✗ clearSession:', err.message);
  }
}

module.exports = { getSession, saveSession, clearSession, cleanupExpiredSessions };
