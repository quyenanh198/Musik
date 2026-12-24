import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Catalog, CloudStatus } from '../../shared/catalog.js';
import { createApp } from '../app.js';
import { createR2Client, type R2Client } from '../r2.js';
import { makeWav } from './wav.js';

let dir: string;
let app: ReturnType<typeof createApp>;
let store: Map<string, string>;
let log: string[];
let offline: boolean;

const bucket: R2Client = {
  async list() {
    if (offline) throw new Error('fetch failed');
    return new Set(store.keys());
  },
  async put(key, body) {
    if (offline) throw new Error('fetch failed');
    log.push(`put ${key}`);
    store.set(key, typeof body === 'string' ? body : `<${body.size} bytes>`);
  },
  async delete(key) {
    log.push(`delete ${key}`);
    store.delete(key);
  },
};

const status = async () => (await request(app).get('/api/cloud')).body as CloudStatus;
const settled = () => vi.waitFor(async () => expect((await status()).running).toBe(false));
const sync = async () => {
  await settled();
  expect((await request(app).post('/api/cloud/sync')).status).toBe(202);
  await settled();
};
const catalog = () => JSON.parse(store.get('catalog.json') as string) as Catalog;
const addTrack = async (name: string, seconds = 1) =>
  (await request(app).post('/api/tracks').attach('file', makeWav(seconds), { filename: name, contentType: 'audio/wav' })).body.id as number;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  dir = mkdtempSync(path.join(tmpdir(), 'musik-cloud-'));
  store = new Map();
  log = [];
  offline = false;
  app = createApp({ dbPath: path.join(dir, 't.db'), uploadDir: path.join(dir, 'up'), r2: bucket });
});

afterEach(() => {
  app.locals.close();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('cloud sync', () => {
  it('uploads the files first and publishes the catalog last', async () => {
    const id = await addTrack('a.wav');
    await request(app).put(`/api/tracks/${id}/lyrics`).send({ text: '[00:01.00]Một\n[00:02.00]Hai' });
    const list = (await request(app).post('/api/playlists').send({ name: 'Đen' })).body.id as number;
    await request(app).post(`/api/playlists/${list}/tracks`).send({ trackIds: [id] });
    await sync();

    expect(log.at(-1)).toBe('put catalog.json');
    const { tracks, playlists, files } = catalog();
    expect(tracks).toEqual((await request(app).get('/api/tracks')).body);
    expect(playlists).toMatchObject([{ name: 'Đen', trackCount: 1, trackIds: [id] }]);
    expect(store.get(files[id].audio.key)).toBe(`<${files[id].audio.size} bytes>`);
    expect(JSON.parse(store.get(files[id].lyrics as string) as string)).toMatchObject({ source: 'manual', synced: '[00:01.00]Một\n[00:02.00]Hai' });
  });

  it('uploads only what is new and removes what was deleted here', async () => {
    const gone = await addTrack('a.wav', 1);
    const kept = await addTrack('b.wav', 2);
    await sync();
    const { files } = catalog();
    log = [];
    store.set('someone-elses.txt', 'x');
    await request(app).delete(`/api/tracks/${gone}`);
    await sync();
    expect(log).toEqual(['put catalog.json', `delete ${files[gone].audio.key}`]);
    expect(catalog().tracks.map((track) => track.id)).toEqual([kept]);
    expect(store.has('someone-elses.txt')).toBe(true);
  });

  it('keeps the site as it was while offline and catches up afterwards', async () => {
    await addTrack('a.wav');
    await sync();
    const before = store.get('catalog.json');
    offline = true;
    await addTrack('b.wav', 2);
    await sync();
    expect((await status()).error).toBe('fetch failed');
    expect(store.get('catalog.json')).toBe(before);
    offline = false;
    await sync();
    expect((await status()).error).toBeNull();
    expect(catalog().tracks).toHaveLength(2);
  });

  it('never deletes or empties the cloud because files are missing on disk', async () => {
    await addTrack('a.wav', 1);
    const b = await addTrack('b.wav', 2);
    await sync();
    const audio = [...store.keys()].filter((key) => key.startsWith('audio/'));
    const before = store.get('catalog.json');

    const up = path.join(dir, 'up');
    rmSync(path.join(up, catalog().files[b].audio.key.replace('audio/', '')));
    await sync();
    expect(catalog().tracks).toHaveLength(1);
    expect([...store.keys()]).toEqual(expect.arrayContaining(audio));

    store.set('catalog.json', before as string);
    rmSync(up, { recursive: true });
    mkdirSync(up);
    expect(readdirSync(up)).toEqual([]);
    await sync();
    expect((await status()).error).toMatch(/empty library/);
    expect(store.get('catalog.json')).toBe(before);
  });

  it('is off without a bucket', async () => {
    const plain = createApp({ dbPath: path.join(dir, 'p.db'), uploadDir: path.join(dir, 'p') });
    expect((await request(plain).get('/api/cloud')).body.configured).toBe(false);
    expect((await request(plain).post('/api/cloud/sync')).status).toBe(404);
    plain.locals.close();
  });
});

describe('r2 client', () => {
  it('signs requests, follows list pages and reports the S3 error code', async () => {
    const seen: { url: URL; method: string; auth: string | null }[] = [];
    const client = createR2Client({ endpoint: 'https://acc.r2.test/', bucket: 'musik', accessKeyId: 'id', secretAccessKey: 'secret' }, (async (input, init) => {
      const url = new URL(String(input));
      seen.push({ url, method: init?.method ?? '', auth: new Headers(init?.headers).get('authorization') });
      if (init?.method === 'PUT') return new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 });
      return new Response(
        url.searchParams.has('continuation-token')
          ? '<R><Contents><Key>b&amp;c</Key></Contents></R>'
          : '<R><Contents><Key>a</Key></Contents><NextContinuationToken>t+/=</NextContinuationToken></R>',
      );
    }) as typeof fetch);
    expect([...(await client.list())]).toEqual(['a', 'b&c']);
    expect(seen[1].url.searchParams.get('continuation-token')).toBe('t+/=');
    expect(seen[0].auth).toMatch(/^AWS4-HMAC-SHA256 Credential=id\//);
    await expect(client.put('audio/x.mp3', 'x', 'audio/mpeg')).rejects.toThrow('R2 PUT failed: 403 AccessDenied');
    expect(seen[2].url.pathname).toBe('/musik/audio/x.mp3');
  });
});
