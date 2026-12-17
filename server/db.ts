import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tracks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  artist TEXT NOT NULL DEFAULT '',
  album TEXT NOT NULL DEFAULT '',
  duration REAL NOT NULL DEFAULT 0,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  filename TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS playlists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS playlist_tracks (
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  PRIMARY KEY (playlist_id, track_id)
);
-- Lyrics per track (see lyrics.ts): one row once looked up, including "none found".
CREATE TABLE IF NOT EXISTS lyrics (
  track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
  synced TEXT,
  plain TEXT,
  source TEXT NOT NULL,
  offset_ms INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
-- The primary key only helps lookups by playlist; deleting a track cascades by track_id.
CREATE INDEX IF NOT EXISTS playlist_tracks_track ON playlist_tracks(track_id);
`;

export type Db = DatabaseSync;

// Columns added after the first release; applied to older databases on open.
const MIGRATIONS: Array<[column: string, ddl: string]> = [
  ['year', 'ALTER TABLE tracks ADD COLUMN year INTEGER'],
  ['genre', "ALTER TABLE tracks ADD COLUMN genre TEXT NOT NULL DEFAULT ''"],
  ['cover', 'ALTER TABLE tracks ADD COLUMN cover TEXT'],
  // Where an imported track came from, so the same file is never imported twice and a
  // rename on either side can be carried over: source_id is the stable half of the
  // remote path, source_path the current one (its basename = the last name we synced).
  ['source_app', 'ALTER TABLE tracks ADD COLUMN source_app TEXT'],
  ['source_id', 'ALTER TABLE tracks ADD COLUMN source_id TEXT'],
  ['source_path', 'ALTER TABLE tracks ADD COLUMN source_path TEXT'],
];

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  // WAL lets the many small reads (list, stream lookups) proceed while a write is in flight; busy_timeout turns a
  // momentary lock into a short wait instead of an immediate "database is locked" error.
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
  const have = new Set((db.prepare('PRAGMA table_info(tracks)').all() as { name: string }[]).map((c) => c.name));
  for (const [column, ddl] of MIGRATIONS) if (!have.has(column)) db.exec(ddl);
  db.exec(SOURCE_INDEX);
  return db;
}

export const TRACK_COLUMNS = `
  id, title, artist, album, year, genre, cover, duration,
  mime_type AS mimeType, size, created_at AS createdAt,
  source_app AS sourceApp,
  (SELECT CASE WHEN l.synced IS NOT NULL THEN 'synced' WHEN l.plain IS NOT NULL THEN 'plain' END
     FROM lyrics l WHERE l.track_id = id) AS lyrics
`;

/** Index on the import source, so listing what is already imported stays cheap. */
export const SOURCE_INDEX = 'CREATE INDEX IF NOT EXISTS tracks_source ON tracks(source_app, source_id)';
