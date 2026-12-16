// Consistent snapshot of the database, safe while Musik is running.
// The database runs in WAL mode, so copying musik.db on its own can miss recent writes; VACUUM INTO cannot.
// Plain JS on purpose: the Docker image has node but not tsx (`docker exec musik node scripts/backup.mjs`).
//
// Usage: node scripts/backup.mjs [output.db]
// Default output: <data dir>/backups/musik-<timestamp>.db, so a copy of the data folder carries a consistent database.
/* global process, console -- a Node script; eslint.config.js only gives Node globals to server/ */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dataDir = process.env.MUSIK_DATA_DIR ?? path.join(import.meta.dirname, '..', 'data');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const out = path.resolve(process.argv[2] ?? path.join(dataDir, 'backups', `musik-${stamp}.db`));

mkdirSync(path.dirname(out), { recursive: true });
// readOnly: a wrong data folder fails instead of creating an empty database there.
const db = new DatabaseSync(path.join(dataDir, 'musik.db'), { readOnly: true });
try {
  db.exec(`VACUUM INTO '${out.replaceAll("'", "''")}'`);
} finally {
  db.close();
}
console.log(`Database saved to ${out}. Also copy ${path.join(dataDir, 'uploads')} (audio and covers).`);
