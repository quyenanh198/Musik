import { createHash } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { CATALOG_KEY, type Catalog, type CatalogEntry, type CloudStatus } from '../shared/catalog.js';
import type { Lyrics, Playlist, Track } from '../shared/types.js';
import { TRACK_COLUMNS, type Db } from './db.js';
import { HttpError } from './errors.js';
import type { R2Client } from './r2.js';

/** How often the library is compared with what was last published. The comparison is local; R2 is only called on a change. */
const CHECK_EVERY_MS = 60_000;

const COVER_MIME: Record<string, string> = { '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
/** The only keys the sync ever deletes; anything else in the bucket is not ours. */
const OWNED = /^(audio|covers|lyrics)\//;

export interface CloudSync {
  status(): CloudStatus;
  /** Publish now. `force` also re-checks the bucket when nothing changed here. Never rejects: see `status().error`. */
  sync(options?: { force?: boolean }): Promise<void>;
  /** Sync now and whenever the library changes; while offline, keep trying. */
  start(): void;
  stop(): void;
}

interface Snapshot {
  tracks: Track[];
  filenames: Map<number, string>;
  playlists: Catalog['playlists'];
  lyrics: Map<number, string>;
  hash: string;
}

/** The library as it is now, read in one go so that a sync never mixes two states. */
function snapshot(db: Db): Snapshot {
  const tracks = db.prepare(`SELECT ${TRACK_COLUMNS} FROM tracks ORDER BY created_at DESC, id DESC`).all() as unknown as Track[];
  const files = db.prepare('SELECT id, filename FROM tracks').all() as unknown as { id: number; filename: string }[];
  const lists = db.prepare('SELECT id, name, created_at AS createdAt FROM playlists ORDER BY created_at DESC, id DESC').all() as unknown as Omit<Playlist, 'trackCount'>[];
  const members = db.prepare('SELECT track_id AS id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position');
  const playlists = lists.map((list) => {
    const trackIds = (members.all(list.id) as unknown as { id: number }[]).map((row) => row.id);
    return { ...list, trackCount: trackIds.length, trackIds };
  });
  const lyricRows = db
    .prepare("SELECT track_id AS id, source, synced, plain, offset_ms AS offsetMs FROM lyrics WHERE source <> 'none' ORDER BY track_id")
    .all() as unknown as (Lyrics & { id: number })[];
  const lyrics = new Map(lyricRows.map(({ id, source, synced, plain, offsetMs }) => [id, JSON.stringify({ source, synced, plain, offsetMs })]));
  const hash = createHash('sha256').update(JSON.stringify([tracks, files, playlists, [...lyrics]])).digest('hex');
  return { tracks, filenames: new Map(files.map((f) => [f.id, f.filename])), playlists, lyrics, hash };
}

/**
 * One-way mirror of the library to R2 for the listen-only site. New files go up first, then the catalog that points at
 * them, and only then are files nobody points at any more removed. A run that is cut off (network gone, Mac asleep)
 * therefore leaves the site on the previous library, and the next run uploads only what is still missing.
 */
export function createCloudSync(db: Db, uploadDir: string, r2: R2Client | null, checkEveryMs = CHECK_EVERY_MS): CloudSync {
  let published: string | null = null;
  let pending = 0;
  let lastSyncedAt: string | null = null;
  let error: string | null = null;
  let running: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;

  const run = async (client: R2Client, force: boolean) => {
    const lib = snapshot(db);
    if (!force && lib.hash === published) return;

    const remote = await client.list();
    const uploads = new Map<string, () => Promise<void>>();
    const files: Record<string, CatalogEntry> = {};
    const playable: Track[] = [];
    let missing = 0;

    for (const track of lib.tracks) {
      const filename = lib.filenames.get(track.id) as string;
      const file = path.join(uploadDir, filename);
      const info = await stat(file).catch(() => null);
      if (!info) {
        missing += 1;
        continue;
      }
      const audio = { key: `audio/${filename}`, size: info.size, type: track.mimeType };
      uploads.set(audio.key, async () => client.put(audio.key, await openAsBlob(file), audio.type));

      let cover: string | null = null;
      if (track.cover) {
        const coverFile = path.join(uploadDir, 'covers', track.cover);
        const type = COVER_MIME[path.extname(track.cover)];
        if (type && (await stat(coverFile).catch(() => null))) {
          const key = (cover = `covers/${track.cover}`);
          uploads.set(key, async () => client.put(key, await openAsBlob(coverFile), type));
        }
      }

      let lyrics: string | null = null;
      const text = lib.lyrics.get(track.id);
      if (text) {
        const key = (lyrics = `lyrics/${createHash('sha256').update(text).digest('hex')}.json`);
        uploads.set(key, () => client.put(key, text, 'application/json'));
      }

      files[track.id] = { audio, cover, lyrics };
      playable.push(cover ? track : { ...track, cover: null });
    }

    // An unmounted data folder or a lost database looks just like an emptied library; do not wipe the site for it.
    if (playable.length === 0 && [...remote].some((key) => key.startsWith('audio/'))) {
      throw new Error('No playable track here but the cloud has some; not replacing it with an empty library');
    }

    const wanted = new Set(uploads.keys());
    const todo = [...uploads].filter(([key]) => !remote.has(key));
    pending = todo.length;
    for (const [, upload] of todo) {
      if (stopped) return;
      await upload();
      pending -= 1;
    }

    const syncedAt = new Date().toISOString();
    const playlists = lib.playlists.map((list) => {
      const trackIds = list.trackIds.filter((id) => files[id]);
      return { ...list, trackIds, trackCount: trackIds.length };
    });
    const catalog: Catalog = { version: 1, syncedAt, tracks: playable, playlists, files };
    await client.put(CATALOG_KEY, JSON.stringify(catalog), 'application/json');
    lastSyncedAt = syncedAt;

    let removed = 0;
    // Files that are missing here may only be out of reach for now: keep every remote copy until all are back.
    if (missing === 0) {
      for (const key of remote) {
        if (!OWNED.test(key) || wanted.has(key)) continue;
        await client.delete(key);
        removed += 1;
      }
    } else {
      console.warn(`cloud: ${missing} track file(s) missing on disk, left out`);
    }
    published = lib.hash;
    console.log(`cloud: published ${playable.length} track(s), uploaded ${todo.length}, removed ${removed}`);
  };

  const sync: CloudSync['sync'] = ({ force = false } = {}) => {
    if (!r2 || stopped) return Promise.resolve();
    running ??= run(r2, force)
      .then(() => {
        error = null;
      })
      .catch((e: Error) => {
        // Offline is normal here: say it once, not every minute.
        if (error !== e.message) console.warn(`cloud: sync failed, will retry: ${e.message}`);
        error = e.message;
      })
      .finally(() => {
        running = null;
        pending = 0;
      });
    return running;
  };

  return {
    status: () => ({ configured: r2 !== null, running: running !== null, pending, lastSyncedAt, error }),
    sync,
    start() {
      if (!r2 || timer) return;
      void sync();
      timer = setInterval(() => void sync(), checkEveryMs);
      timer.unref();
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
    },
  };
}

export function cloudRouter(cloud: CloudSync): Router {
  const router = Router();
  router.get('/', (_req, res) => {
    res.json(cloud.status());
  });
  /** Start a sync and answer at once: the first one can take many minutes. */
  router.post('/sync', (_req, res) => {
    if (!cloud.status().configured) throw new HttpError(404, 'Cloud sync is not configured');
    void cloud.sync({ force: true });
    res.status(202).json(cloud.status());
  });
  return router;
}
