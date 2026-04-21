const Database = require('better-sqlite3');
const path = require('path');

const dbPath = path.join(__dirname, '..', 'data', 'visits.db');

const db = new Database(dbPath);

db.exec(`
  CREATE TABLE IF NOT EXISTS visit_jobs (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'reçu',
    original_file_url TEXT,
    wav_file_url TEXT,
    duration_sec REAL,
    error_message TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

console.log('Table visit_jobs créée (ou déjà existante). DB:', dbPath);
db.close();
