import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { pickCandidate } from '../lyrics.js';
import { makeWav } from './wav.js';

const LRC = '[00:01.00]Một\n[00:02.50]Hai\n[00:04.00]Ba';

let dir: string;
let app: ReturnType<typeof createApp>;
let calls: string[];
let answer: (url: URL) => { status: number; body?: unknown };

const fakeFetch = (async (input: string | URL) => {
  const url = new URL(String(input));
  calls.push(url.pathname + url.search);
  const { status, body } = answer(url);
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'musik-lyrics-'));
  calls = [];
  answer = () => ({ status: 404 });
  app = createApp({ dbPath: path.join(dir, 't.db'), uploadDir: path.join(dir, 'up'), lyricsUrl: 'http://lrclib.test', lyricsFetch: fakeFetch, lyricsMinGapMs: 0 });
});

afterEach(() => {
  app.locals.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A 2-second WAV named like a YouTube rip, so it has no artist tag. */
const addTrack = async (name = 'Đen - Mười Năm ft. Ngọc Linh (M⧸V).wav') => {
  const res = await request(app).post('/api/tracks').attach('file', makeWav(2), { filename: name, contentType: 'audio/wav' });
  expect(res.status).toBe(201);
  return res.body as { id: number; title: string; lyrics: string | null };
};

describe('lyrics', () => {
  it('finds synced lyrics on LRCLIB, using the artist and title hidden in a YouTube title', async () => {
    answer = (url) =>
      url.pathname === '/api/get'
        ? { status: 200, body: { trackName: 'Mười Năm', artistName: 'Đen', duration: 2, syncedLyrics: LRC, plainLyrics: 'Một\nHai\nBa' } }
        : { status: 404 };
    const track = await addTrack('Đen - Mười Năm ft. Ngọc Linh (Official MV).wav');
    const res = await request(app).get(`/api/tracks/${track.id}/lyrics`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ source: 'lrclib', synced: LRC, offsetMs: 0 });
    const get = new URL(`http://x${calls[0]}`);
    expect(get.pathname).toBe('/api/get');
    expect(get.searchParams.get('track_name')).toBe('Mười Năm');
    expect(get.searchParams.get('artist_name')).toBe('Đen');
    // The track list now says it has synced lyrics.
    const list = await request(app).get('/api/tracks');
    expect(list.body[0].lyrics).toBe('synced');
  });

  it('reads "Title - Artist" the other way round when the first reading finds nothing', async () => {
    answer = (url) =>
      url.pathname === '/api/search' && url.searchParams.get('track_name') === 'Nước Ngoài'
        ? { status: 200, body: [{ trackName: 'Nước Ngoài', artistName: 'Phan Mạnh Quỳnh', duration: 2, syncedLyrics: LRC }] }
        : { status: 404 };
    const track = await addTrack('Nước Ngoài - Phan Mạnh Quỳnh ｜ Official Music Video.wav');
    expect((await request(app).get(`/api/tracks/${track.id}/lyrics`)).body.source).toBe('lrclib');
  });

  it('waits and retries when LRCLIB says too many requests', async () => {
    let n = 0;
    answer = () => (++n === 1 ? { status: 429 } : { status: 200, body: [{ trackName: 'Mười Năm', artistName: 'Đen', duration: 2, syncedLyrics: LRC }] });
    const track = await addTrack('Đen - Mười Năm.wav');
    const started = Date.now();
    expect((await request(app).get(`/api/tracks/${track.id}/lyrics`)).body.source).toBe('lrclib');
    expect(Date.now() - started).toBeGreaterThanOrEqual(4000);
  }, 15_000);

  it('remembers a miss instead of searching on every play', async () => {
    const track = await addTrack();
    expect((await request(app).get(`/api/tracks/${track.id}/lyrics`)).body.source).toBe('none');
    const searched = calls.length;
    expect(searched).toBeGreaterThan(0);
    await request(app).get(`/api/tracks/${track.id}/lyrics`);
    expect(calls.length).toBe(searched);
  });

  it('does not remember a miss when LRCLIB is unreachable', async () => {
    answer = () => ({ status: 503 });
    const track = await addTrack();
    expect((await request(app).get(`/api/tracks/${track.id}/lyrics`)).body.source).toBe('none');
    const first = calls.length;
    await request(app).get(`/api/tracks/${track.id}/lyrics`);
    expect(calls.length).toBeGreaterThan(first);
  });

  it('looks again after the title or artist is edited', async () => {
    const track = await addTrack('random upload.wav');
    await request(app).get(`/api/tracks/${track.id}/lyrics`);
    answer = (url) =>
      url.pathname === '/api/search'
        ? { status: 200, body: [{ trackName: 'Thanh Xuân', artistName: 'Da LAB', duration: 2, syncedLyrics: LRC }] }
        : { status: 404 };
    const edit = await request(app).patch(`/api/tracks/${track.id}`).send({ title: 'Thanh Xuân', artist: 'Da LAB' });
    expect(edit.status).toBe(200);
    expect(edit.body.lyrics).toBe('synced');
  });

  it('keeps hand-typed lyrics through edits, but an explicit search replaces them', async () => {
    const track = await addTrack();
    const put = await request(app).put(`/api/tracks/${track.id}/lyrics`).send({ text: 'lời tự gõ' });
    expect(put.body).toMatchObject({ source: 'manual', plain: 'lời tự gõ', synced: null });
    answer = () => ({ status: 200, body: [{ trackName: 'Mười Năm', duration: 2, syncedLyrics: LRC }] });
    await request(app).patch(`/api/tracks/${track.id}`).send({ title: 'Mười Năm', artist: 'Đen' });
    expect((await request(app).get(`/api/tracks/${track.id}/lyrics`)).body.source).toBe('manual');
    const search = await request(app).post(`/api/tracks/${track.id}/lyrics/search`);
    expect(search.body.source).toBe('lrclib');
  });

  it('stores pasted LRC as synced lyrics and keeps the offset across a new search', async () => {
    const track = await addTrack();
    expect((await request(app).put(`/api/tracks/${track.id}/lyrics`).send({ text: LRC })).body).toMatchObject({ synced: LRC, plain: 'Một\nHai\nBa' });
    expect((await request(app).put(`/api/tracks/${track.id}/lyrics`).send({ offsetMs: 750 })).body.offsetMs).toBe(750);
    expect((await request(app).post(`/api/tracks/${track.id}/lyrics/search`)).body.offsetMs).toBe(750);
    expect((await request(app).put(`/api/tracks/${track.id}/lyrics`).send({})).status).toBe(400);
    expect((await request(app).put(`/api/tracks/${track.id}/lyrics`).send({ offsetMs: 'x' })).status).toBe(400);
  });

  it('is gone with the track', async () => {
    const track = await addTrack();
    await request(app).put(`/api/tracks/${track.id}/lyrics`).send({ text: LRC });
    await request(app).delete(`/api/tracks/${track.id}`);
    expect((await request(app).get(`/api/tracks/${track.id}/lyrics`)).status).toBe(404);
  });

  it('stays offline when no LRCLIB url is configured', async () => {
    app.locals.close();
    app = createApp({ dbPath: path.join(dir, 'off.db'), uploadDir: path.join(dir, 'up2'), lyricsFetch: fakeFetch });
    const track = await addTrack();
    expect((await request(app).get(`/api/tracks/${track.id}/lyrics`)).body.source).toBe('none');
    expect(calls).toHaveLength(0);
  });
});

describe('pickCandidate', () => {
  const want = { title: 'What is Love', duration: 200 };
  it('refuses a candidate whose length matches but whose title shares nothing', () => {
    expect(pickCandidate([{ trackName: 'Reloaded (Radio Edit)', duration: 201, syncedLyrics: LRC }], want)).toBeNull();
  });
  it('prefers synced lyrics with a matching title and length', () => {
    const plain = { trackName: 'What Is Love', duration: 200, plainLyrics: 'x' };
    const synced = { trackName: 'What Is Love', duration: 199, syncedLyrics: LRC };
    const other = { trackName: 'What Is Love', duration: 260, syncedLyrics: LRC };
    expect(pickCandidate([plain, other, synced], want)).toBe(synced);
  });
  it('in loose mode accepts a longer rip only when title and artist match', () => {
    const mv = { title: 'Bức Tường', artist: 'Mắt Đen', duration: 290 };
    const song = { trackName: 'Bức Tường', artistName: 'Mắt Đen', duration: 262, syncedLyrics: LRC };
    const stranger = { trackName: 'Bức Tường', artistName: 'Someone Else', duration: 289, syncedLyrics: LRC };
    expect(pickCandidate([song], mv)).toBeNull();
    expect(pickCandidate([stranger, song], mv, { loose: true })).toBe(song);
  });
  it('skips instrumentals and empty entries', () => {
    expect(pickCandidate([{ trackName: 'What is Love', duration: 200, instrumental: true }, { trackName: 'What is Love', duration: 200 }], want)).toBeNull();
  });
});

describe('background lyrics lookup', () => {
  const waitFor = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 200; i++) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('timed out');
  };
  const lyricsOf = async (a: ReturnType<typeof createApp>) =>
    ((await request(a).get('/api/tracks')).body as { title: string; lyrics: string | null }[]).map((t) => t.lyrics);

  it('looks lyrics up for a newly added track without anyone opening it', async () => {
    app.locals.close();
    app = createApp({
      dbPath: path.join(dir, 'auto.db'), uploadDir: path.join(dir, 'up'),
      lyricsUrl: 'http://lrclib.test', lyricsFetch: fakeFetch, lyricsMinGapMs: 0, lyricsAuto: true,
    });
    answer = () => ({ status: 200, body: [{ trackName: 'Mười Năm', artistName: 'Đen', duration: 2, syncedLyrics: LRC }] });
    await addTrack('Đen - Mười Năm.wav');
    await waitFor(async () => (await lyricsOf(app))[0] === 'synced');
  });

  it('on start, looks up the tracks already in the library that have no lyrics yet', async () => {
    await addTrack('Đen - Mười Năm.wav'); // added while background lookup is off
    expect(calls).toHaveLength(0);
    app.locals.close();
    answer = () => ({ status: 200, body: [{ trackName: 'Mười Năm', artistName: 'Đen', duration: 2, syncedLyrics: LRC }] });
    app = createApp({
      dbPath: path.join(dir, 't.db'), uploadDir: path.join(dir, 'up'),
      lyricsUrl: 'http://lrclib.test', lyricsFetch: fakeFetch, lyricsMinGapMs: 0, lyricsAuto: true,
    });
    await waitFor(async () => (await lyricsOf(app))[0] === 'synced');
  });
});
