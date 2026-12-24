import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Catalog } from '../shared/catalog';
import type { Track } from '../shared/types';
import worker, { parseRange } from './worker';

const ISSUER = 'https://team.cloudflareaccess.com';
const AUD = 'musik-aud';
const SONG = '0123456789';

const track = (id: number) => ({ id, title: `T${id}`, cover: null }) as Track;
const catalog: Catalog = {
  version: 1,
  syncedAt: '2026-01-01T00:00:00.000Z',
  tracks: [track(2), track(1)],
  playlists: [{ id: 5, name: 'Đen', createdAt: 'x', trackCount: 2, trackIds: [1, 2] }],
  files: {
    1: { audio: { key: 'audio/1.mp3', size: SONG.length, type: 'audio/mpeg' }, cover: null, lyrics: 'lyrics/1.json' },
    2: { audio: { key: 'audio/2.mp3', size: 5, type: 'audio/mpeg' }, cover: null, lyrics: null },
  },
};

const makeBucket = (objects: Record<string, string>) => ({
  get: async (key: string, options?: { range?: { offset: number; length: number } }) => {
    if (!(key in objects)) return null;
    const { offset, length } = options?.range ?? { offset: 0, length: objects[key].length };
    const res = new Response(objects[key].slice(offset, offset + length));
    return { body: res.body, etag: 'e', json: () => res.json() };
  },
});

let keys: CryptoKeyPair;
let env: Parameters<typeof worker.fetch>[1];

const b64 = (data: ArrayBuffer | string) => Buffer.from(data as string).toString('base64url');
const token = async (claims: object = {}, signer = keys.privateKey, alg = 'RS256') => {
  const body = { iss: ISSUER, aud: [AUD], exp: Date.now() / 1000 + 60, ...claims };
  const head = `${b64(JSON.stringify({ alg, kid: 'k1' }))}.${b64(JSON.stringify(body))}`;
  return `${head}.${b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signer, new TextEncoder().encode(head)))}`;
};
const call = async (path: string, init: RequestInit = {}, jwt?: string | null) => {
  const headers = new Headers(init.headers);
  const auth = jwt === undefined ? await token() : jwt;
  if (auth) headers.set('Cf-Access-Jwt-Assertion', auth);
  return worker.fetch(new Request(`https://listen.test${path}`, { ...init, headers }) as never, env, {} as never) as unknown as Promise<Response>;
};

const newKeys = () =>
  crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']) as Promise<CryptoKeyPair>;

beforeAll(async () => {
  keys = await newKeys();
  const jwk = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'k1' };
  vi.stubGlobal('fetch', async () => Response.json({ keys: [jwk] }));
});

beforeEach(() => {
  const bucket = makeBucket({
    'catalog.json': JSON.stringify(catalog),
    'audio/1.mp3': SONG,
    'lyrics/1.json': JSON.stringify({ source: 'lrclib', synced: '[00:01.00]a', plain: 'a', offsetMs: 0 }),
  });
  env = { MUSIC: bucket as never, ACCESS_ISSUER: ISSUER, ACCESS_AUD: AUD };
});

describe('listen-only worker: access', () => {
  it('lets nobody in without a valid Access token', async () => {
    const stranger = await newKeys();
    const bad: [string, string | null][] = [
      ['no token', null],
      ['not a token', 'abc'],
      ['another signer', await token({}, stranger.privateKey)],
      ['another application', await token({ aud: ['other'] })],
      ['another team', await token({ iss: 'https://evil.cloudflareaccess.com' })],
      ['expired', await token({ exp: Date.now() / 1000 - 1 })],
      ['no expiry', await token({ exp: undefined })],
      ['alg none', await token({}, keys.privateKey, 'none')],
    ];
    for (const [name, jwt] of bad) expect((await call('/api/tracks/1/stream', {}, jwt)).status, name).toBe(403);
  });
  it('stays closed when the Access settings are missing', async () => {
    env = { ...env, ACCESS_AUD: '' };
    expect((await call('/api/tracks')).status).toBe(403);
  });
  it('refuses every write', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect((await call('/api/tracks/1', { method })).status).toBe(405);
  });
});

describe('listen-only worker: library', () => {
  it('answers like the Mac server', async () => {
    expect(await (await call('/api/tracks')).json()).toEqual(catalog.tracks);
    expect(await (await call('/api/playlists')).json()).toEqual([{ id: 5, name: 'Đen', createdAt: 'x', trackCount: 2 }]);
    expect(await (await call('/api/playlists/5')).json()).toMatchObject({ name: 'Đen', tracks: [{ id: 1 }, { id: 2 }] });
    expect(await (await call('/api/tracks/1/lyrics')).json()).toMatchObject({ source: 'lrclib' });
    expect(await (await call('/api/tracks/2/lyrics')).json()).toMatchObject({ source: 'none' });
    for (const path of ['/api/playlists/9', '/api/tracks/9/stream', '/api/tracks/1/cover', '/api/cloud']) {
      expect((await call(path)).status, path).toBe(404);
    }
  });
  it('streams whole files and ranges, so seeking works', async () => {
    const whole = await call('/api/tracks/1/stream');
    expect([whole.status, await whole.text()]).toEqual([200, SONG]);
    const part = await call('/api/tracks/1/stream', { headers: { Range: 'bytes=4-' } });
    expect([part.status, part.headers.get('Content-Range'), await part.text()]).toEqual([206, 'bytes 4-9/10', '456789']);
    expect((await call('/api/tracks/1/stream', { headers: { Range: 'bytes=10-' } })).status).toBe(416);
  });
  it('says so when nothing was synced yet', async () => {
    env = { ...env, MUSIC: makeBucket({}) as never };
    expect((await call('/api/tracks')).status).toBe(503);
  });
});

describe('parseRange', () => {
  it('reads the forms browsers send', () => {
    expect(parseRange(null, 10)).toBeNull();
    expect(parseRange('bytes=0-1', 10)).toEqual({ offset: 0, length: 2 });
    expect(parseRange('bytes=8-99', 10)).toEqual({ offset: 8, length: 2 });
    expect(parseRange('bytes=-3', 10)).toEqual({ offset: 7, length: 3 });
    expect(parseRange('bytes=0-1,3-4', 10)).toBeNull();
    expect(parseRange('bytes=12-', 10)).toBe('bad');
  });
});
