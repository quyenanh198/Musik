import { parseFile } from 'music-metadata';
import path from 'node:path';
import type { Db } from './db.js';
import type { Lyrics, LyricsSource } from '../shared/types.js';
import { formatStamp, lrcToPlain, parseLrc } from '../shared/lrc.js';
import { mainArtist, searchTitle, stripNoise } from '../shared/titleParse.js';

/**
 * Lyrics for a track, looked up once and kept in the `lyrics` table:
 *   1. lyrics embedded in the file (ID3 SYLT/USLT, Vorbis LYRICS…),
 *   2. LRCLIB (https://lrclib.net), a free open database of synced lyrics.
 * A miss is stored too (source 'none'), so playing the track again does not search again until it is stale or
 * the metadata changes. Lyrics typed by hand (source 'manual') are never replaced by a search the user did not ask for.
 */

/** A miss is retried after this long, in case LRCLIB gained the song meanwhile. */
const MISS_TTL_MS = 14 * 24 * 3600 * 1000;
/** LRCLIB durations are whole seconds and rips differ a little; further apart than this is another recording. */
const DURATION_SLACK_S = 4;
/** A music-video rip runs longer than the song (intro, outro); with title and artist both matching, allow this much. */
const LOOSE_SLACK_S = 45;
const MAX_OFFSET_MS = 60_000;

interface Row {
  synced: string | null;
  plain: string | null;
  source: LyricsSource;
  offset_ms: number;
  updated_at: string;
}

interface TrackRow {
  id: number;
  title: string;
  artist: string;
  album: string;
  duration: number;
  filename: string;
}

interface Candidate {
  trackName?: string;
  artistName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

export interface LyricsOptions {
  /** LRCLIB base URL; empty string turns online lookups off. */
  lrclibUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Least time between two LRCLIB requests. */
  minGapMs?: number;
  /** How often to look again for tracks still without lyrics (old misses); 0 turns the timer off. */
  sweepEveryMs?: number;
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * The best candidate for this track, or null. Strict: the length decides, synced beats plain, a matching title
 * breaks ties. Loose (last resort, for music-video rips that run longer): title and artist must both match and the
 * closest length wins; the timing is then usually off by the intro, which the lyrics offset can fix.
 */
export function pickCandidate(
  cands: Candidate[],
  want: { title: string; duration: number; artist?: string },
  { loose = false } = {},
): Candidate | null {
  const wantTitle = fold(want.title);
  const wantArtist = fold(want.artist ?? '');
  const titleOf = (c: Candidate) => fold(c.trackName ?? '');
  const titleMatch = (c: Candidate) => {
    const name = titleOf(c);
    return name === wantTitle ? 2 : name && (name.includes(wantTitle) || wantTitle.includes(name)) ? 1 : 0;
  };
  const gap = (c: Candidate) => (want.duration > 0 && typeof c.duration === 'number' ? Math.abs(c.duration - want.duration) : 0);
  const usable = cands.filter((c) => {
    if (c.instrumental || !(c.syncedLyrics || c.plainLyrics)) return false;
    if (loose) return titleMatch(c) > 0 && (!wantArtist || sharesWord(fold(c.artistName ?? ''), wantArtist)) && gap(c) <= LOOSE_SLACK_S;
    if (gap(c) > DURATION_SLACK_S) return false;
    // Without a length to compare, insist on the title.
    return want.duration > 0 || titleMatch(c) > 0;
  });
  const score = (c: Candidate) => (c.syncedLyrics ? 4 : 0) + titleMatch(c);
  usable.sort((a, b) => score(b) - score(a) || gap(a) - gap(b));
  const best = usable[0];
  // A length match alone, with a title that shares nothing, is how "What is Love" became another song: refuse it.
  if (best && titleMatch(best) === 0 && titleOf(best) && !sharesWord(titleOf(best), wantTitle)) return null;
  return best ?? null;
}

const sharesWord = (a: string, b: string) => {
  const words = new Set(a.split(' ').filter((w) => w.length > 1));
  return b.split(' ').some((w) => w.length > 1 && words.has(w));
};

/** Embedded lyrics as LRC (synced) or text (plain); null when the file has none. */
export async function readEmbeddedLyrics(filePath: string): Promise<{ synced: string | null; plain: string | null } | null> {
  try {
    const meta = await parseFile(filePath, { skipCovers: true });
    for (const tag of meta.common.lyrics ?? []) {
      const sync = tag.syncText?.filter((s) => typeof s.timestamp === 'number') ?? [];
      if (sync.length >= 2) {
        // SYLT stamps are milliseconds when the frame says so (the usual case); music-metadata passes them through.
        const synced = sync.map((s) => `${formatStamp((s.timestamp as number) / 1000)}${s.text.trim()}`).join('\n');
        return { synced, plain: lrcToPlain(synced) };
      }
      const text = tag.text?.trim();
      if (text) return parseLrc(text) ? { synced: text, plain: lrcToPlain(text) } : { synced: null, plain: text };
    }
  } catch {
    /* unreadable tags: no embedded lyrics */
  }
  return null;
}

export function createLyricsService(db: Db, uploadDir: string, options: LyricsOptions = {}) {
  // The table itself is created with the rest of the schema in db.ts.
  const lrclib = (options.lrclibUrl ?? 'https://lrclib.net').replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? 10_000;
  const doFetch = options.fetchImpl ?? fetch;

  const selectRow = db.prepare('SELECT synced, plain, source, offset_ms, updated_at FROM lyrics WHERE track_id = ?');
  const selectTrack = db.prepare('SELECT id, title, artist, album, duration, filename FROM tracks WHERE id = ?');
  const upsert = db.prepare(`
    INSERT INTO lyrics (track_id, synced, plain, source, offset_ms, updated_at)
    VALUES (?, ?, ?, ?, COALESCE((SELECT offset_ms FROM lyrics WHERE track_id = ?), 0), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ON CONFLICT(track_id) DO UPDATE SET synced = excluded.synced, plain = excluded.plain, source = excluded.source,
      offset_ms = excluded.offset_ms, updated_at = excluded.updated_at`);
  const setOffset = db.prepare('UPDATE lyrics SET offset_ms = ? WHERE track_id = ?');
  const inflight = new Map<number, Promise<Lyrics>>();
  // Tracks never looked up, and misses older than MISS_TTL_MS. Newest first, so just-added songs come first.
  const selectMissing = db.prepare(`
    SELECT t.id FROM tracks t LEFT JOIN lyrics l ON l.track_id = t.id
    WHERE l.track_id IS NULL OR (l.source = 'none' AND l.updated_at < ?)
    ORDER BY t.id DESC`);

  const toLyrics = (row: Row | undefined): Lyrics =>
    row ? { source: row.source, synced: row.synced, plain: row.plain, offsetMs: row.offset_ms } : { source: 'none', synced: null, plain: null, offsetMs: 0 };

  const read = (id: number) => selectRow.get(id) as Row | undefined;

  // LRCLIB is a free service: one request at a time, a short gap between them, and when it says "too many"
  // (429) wait as long as it asks before trying again.
  let queue: Promise<unknown> = Promise.resolve();
  let lastAt = 0;
  const politely = <T>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(async () => {
      const wait = lastAt + (options.minGapMs ?? 600) - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try {
        return await job();
      } finally {
        lastAt = Date.now();
      }
    });
    queue = run.catch(() => {});
    return run;
  };

  const get = async (url: string): Promise<unknown> => {
    for (let attempt = 0; ; attempt++) {
      const res = await politely(() =>
        doFetch(url, { headers: { 'User-Agent': 'Musik/0.1 (self-hosted music player)' }, signal: AbortSignal.timeout(timeoutMs) }),
      );
      if (res.status === 429 && attempt < 2) {
        const after = Number(res.headers.get('retry-after'));
        await new Promise((r) => setTimeout(r, Math.min(30, Number.isFinite(after) && after > 0 ? after : 5 * (attempt + 1)) * 1000));
        continue;
      }
      // 404: nothing there. 400: LRCLIB refuses the question (an hour-long mix, say), which asking again won't change.
      if (res.status === 404 || res.status === 400) return null;
      if (!res.ok) throw new Error(`LRCLIB ${res.status}`);
      return res.json();
    }
  };

  /**
   * What to search for, best guess first: the tags; then a YouTube-style "A - B" title read both ways (it is usually
   * "Artist - Title", sometimes "Title - Artist"); then the whole cleaned title as free text.
   */
  const attemptsFor = (t: TrackRow) => {
    const out: { title: string; artist: string }[] = [];
    const add = (title: string, artist: string) => {
      const entry = { title: searchTitle(title), artist: mainArtist(artist) };
      if (entry.title && !out.some((o) => o.title === entry.title && o.artist === entry.artist)) out.push(entry);
    };
    if (t.artist) add(t.title, t.artist);
    const clean = stripNoise(t.title);
    const parts = clean.split(/\s+[-–—]\s+/);
    if (parts.length >= 2) {
      add(parts.slice(1).join(' - '), parts[0]);
      add(parts[0], parts.slice(1).join(' - '));
    }
    add(clean.replace(/\s+[-–—]\s+/g, ' '), '');
    // Last: each part alone as free text ("HẾT HỒN" when the second part is a list of names LRCLIB spells differently).
    if (parts.length >= 2) for (const part of parts) add(part, '');
    return out;
  };

  const searchOnline = async (t: TrackRow): Promise<Candidate | null> => {
    if (!lrclib) return null;
    const qs = (params: Record<string, string>) => new URLSearchParams(params).toString();
    const seen: { cands: Candidate[]; want: { title: string; artist: string; duration: number } }[] = [];
    for (const { title, artist } of attemptsFor(t)) {
      const want = { title, artist, duration: t.duration };
      if (artist && t.duration > 0) {
        const exact = (await get(
          `${lrclib}/api/get?${qs({ track_name: title, artist_name: artist, album_name: t.album, duration: String(Math.round(t.duration)) })}`,
        )) as Candidate | null;
        const hit = exact ? pickCandidate([exact], want) : null;
        if (hit) return hit;
      }
      const found = (await get(`${lrclib}/api/search?${artist ? qs({ track_name: title, artist_name: artist }) : qs({ q: title })}`)) as
        | Candidate[]
        | null;
      const cands = Array.isArray(found) ? found : [];
      const hit = pickCandidate(cands, want);
      if (hit) return hit;
      seen.push({ cands, want });
    }
    // Nothing close in length: accept a longer or shorter rip of the same song by the same artist.
    for (const { cands, want } of seen) {
      if (!want.artist) continue;
      const hit = pickCandidate(cands, want, { loose: true });
      if (hit) return hit;
    }
    return null;
  };

  const lookup = async (id: number): Promise<Lyrics> => {
    const t = selectTrack.get(id) as TrackRow | undefined;
    if (!t) throw new Error('Track not found');
    const embedded = await readEmbeddedLyrics(path.join(uploadDir, t.filename));
    if (embedded) {
      upsert.run(id, embedded.synced, embedded.plain, 'embedded', id);
      return toLyrics(read(id));
    }
    let hit: Candidate | null;
    try {
      hit = await searchOnline(t);
    } catch (error) {
      // Offline or LRCLIB down: answer "none" now but do not remember the miss, so the next play tries again.
      console.warn(`lyrics lookup for track ${id} failed: ${(error as Error).message}`);
      return toLyrics(read(id));
    }
    if (hit) {
      const synced = hit.syncedLyrics?.trim() || null;
      upsert.run(id, synced, hit.plainLyrics?.trim() || (synced ? lrcToPlain(synced) : null), 'lrclib', id);
    } else {
      upsert.run(id, null, null, 'none', id);
    }
    return toLyrics(read(id));
  };

  /** One lookup per track at a time; a second caller waits for the first. */
  const resolve = (id: number): Promise<Lyrics> => {
    const running = inflight.get(id);
    if (running) return running;
    const job = lookup(id).finally(() => inflight.delete(id));
    inflight.set(id, job);
    return job;
  };

  // Background lookups: one pass over every track that has no answer yet. A nudge during a pass queues one more
  // pass, so songs added meanwhile are not missed. A lookup that fails (LRCLIB down) is left for the next pass.
  let auto = false;
  let sweeping = false;
  let again = false;
  const sweep = async (): Promise<void> => {
    if (sweeping) {
      again = true;
      return;
    }
    sweeping = true;
    try {
      do {
        again = false;
        const cutoff = new Date(Date.now() - MISS_TTL_MS).toISOString();
        const ids = (selectMissing.all(cutoff) as { id: number }[]).map((r) => r.id);
        let found = 0;
        for (const id of ids) {
          try {
            const row = read(id);
            if (row && (row.source !== 'none' || row.updated_at >= cutoff)) continue; // answered meanwhile
            const got = await resolve(id);
            if (got.synced || got.plain) found++;
          } catch {
            /* track deleted meanwhile, or the database closed on shutdown */
          }
        }
        if (ids.length) console.log(`lyrics: looked up ${ids.length} track(s), found ${found}`);
      } while (again);
    } catch (error) {
      console.warn(`lyrics: background lookup stopped: ${(error as Error).message}`);
    } finally {
      sweeping = false;
    }
  };

  return {
    /**
     * Look lyrics up in the background for every track that has none yet: now, whenever `nudge` is called (a track
     * was added), and every `sweepEveryMs` for old misses.
     */
    startAuto(): void {
      if (auto) return;
      auto = true;
      void sweep();
      const every = options.sweepEveryMs ?? 6 * 3600 * 1000;
      if (every > 0) setInterval(() => void sweep(), every).unref();
    },
    /** A track was added: look its lyrics up soon (only once `startAuto` ran). */
    nudge(): void {
      if (auto) void sweep();
    },
    /** Resolves once no background pass is running (tests). */
    async idle(): Promise<void> {
      while (sweeping) await new Promise((r) => setTimeout(r, 10));
    },
    /** Stored lyrics; looks them up first when there are none yet or an old miss has gone stale. */
    async get(id: number): Promise<Lyrics> {
      const row = read(id);
      if (row && (row.source !== 'none' || Date.now() - Date.parse(row.updated_at) < MISS_TTL_MS)) return toLyrics(row);
      return resolve(id);
    },
    /** Look again now (the user asked, or the metadata changed). Manual lyrics stay unless `force`. */
    async search(id: number, { force = false } = {}): Promise<Lyrics> {
      const row = read(id);
      if (row?.source === 'manual' && !force) return toLyrics(row);
      return resolve(id);
    },
    /** Lyrics typed or pasted by the user. LRC text becomes synced lyrics; empty text means "this song has none". */
    setManual(id: number, text: string): Lyrics {
      const trimmed = text.trim();
      if (!trimmed) upsert.run(id, null, null, 'manual', id);
      else if (parseLrc(trimmed)) upsert.run(id, trimmed, lrcToPlain(trimmed), 'manual', id);
      else upsert.run(id, null, trimmed, 'manual', id);
      return toLyrics(read(id));
    },
    setOffset(id: number, offsetMs: number): Lyrics {
      const ms = Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, Math.round(offsetMs)));
      if (!read(id)) upsert.run(id, null, null, 'none', id);
      setOffset.run(ms, id);
      return toLyrics(read(id));
    },
    isManual: (id: number) => read(id)?.source === 'manual',
  };
}

export type LyricsService = ReturnType<typeof createLyricsService>;
