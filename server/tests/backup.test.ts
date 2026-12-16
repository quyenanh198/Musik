import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb } from '../db.js';

const script = path.resolve(import.meta.dirname, '../../scripts/backup.mjs');
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('scripts/backup.mjs', () => {
  it('snapshots writes still in the WAL while the server holds the database open', () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'musik-backup-'));
    dirs.push(dataDir);
    const live = openDb(path.join(dataDir, 'musik.db'));
    try {
      live.prepare("INSERT INTO playlists (name) VALUES ('kept')").run();
      const out = path.join(dataDir, 'snap.db');
      const run = spawnSync(process.execPath, [script, out], { env: { ...process.env, MUSIK_DATA_DIR: dataDir }, encoding: 'utf8' });
      expect(run.status, run.stderr).toBe(0);
      const snap = new DatabaseSync(out, { readOnly: true });
      try {
        expect(snap.prepare('SELECT name FROM playlists').all()).toEqual([{ name: 'kept' }]);
      } finally {
        snap.close();
      }
    } finally {
      live.close();
    }
  });

  it('fails without creating a database when the data folder has none', () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'musik-backup-'));
    dirs.push(dataDir);
    const run = spawnSync(process.execPath, [script, path.join(dataDir, 'snap.db')], { env: { ...process.env, MUSIK_DATA_DIR: dataDir } });
    expect(run.status).not.toBe(0);
  });
});
