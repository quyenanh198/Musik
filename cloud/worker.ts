/**
 * The listen-only Musik on Cloudflare: answers the read half of the Musik API from the R2 bucket the Mac publishes to
 * (see server/cloudSync.ts). It has no write route at all; the library is edited on the Mac.
 */
import { CATALOG_KEY, NO_LYRICS, type Catalog, type CatalogEntry } from '../shared/catalog';

export interface Env {
  MUSIC: R2Bucket;
  /** `https://<team>.cloudflareaccess.com` */
  ACCESS_ISSUER: string;
  /** Application Audience (AUD) tag of the Access application in front of this site. */
  ACCESS_AUD: string;
}

const CATALOG_TTL_MS = 10_000;
const KEYS_TTL_MS = 60 * 60_000;

// ---------- who is asking ----------

let accessKeys: { issuer: string; at: number; keys: Map<string, CryptoKey> } | null = null;

const decode = (part: string) => Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const decodeJson = (part: string) => JSON.parse(new TextDecoder().decode(decode(part))) as Record<string, unknown>;

async function loadAccessKeys(issuer: string): Promise<Map<string, CryptoKey>> {
  if (accessKeys?.issuer === issuer && Date.now() - accessKeys.at < KEYS_TTL_MS) return accessKeys.keys;
  const res = await fetch(`${issuer}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access keys: ${res.status}`);
  const { keys: jwks } = (await res.json()) as { keys: (JsonWebKey & { kid: string })[] };
  const keys = new Map<string, CryptoKey>();
  for (const jwk of jwks) {
    keys.set(jwk.kid, await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
  }
  accessKeys = { issuer, at: Date.now(), keys };
  return keys;
}

/**
 * Cloudflare Access already stops strangers at the edge. This checks its signed token again, so a mistake there (the
 * application deleted, a hostname left out) closes the music instead of opening it. Missing settings close it too.
 */
async function isAllowed(request: Request, env: Env): Promise<boolean> {
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token || !env.ACCESS_ISSUER || !env.ACCESS_AUD) return false;
  try {
    const [head, body, signature] = token.split('.');
    const { alg, kid } = decodeJson(head);
    if (alg !== 'RS256') return false;
    const key = (await loadAccessKeys(env.ACCESS_ISSUER)).get(String(kid));
    if (!key) return false;
    if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decode(signature), new TextEncoder().encode(`${head}.${body}`)))) return false;
    const claims = decodeJson(body);
    const now = Date.now() / 1000;
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    return (
      claims.iss === env.ACCESS_ISSUER &&
      audience.includes(env.ACCESS_AUD) &&
      typeof claims.exp === 'number' &&
      claims.exp > now &&
      (claims.nbf === undefined || Number(claims.nbf) <= now + 60)
    );
  } catch (e) {
    console.error(`access check: ${(e as Error).message}`);
    return false;
  }
}

// ---------- the library ----------

let cached: { bucket: R2Bucket; at: number; etag: string; catalog: Catalog } | null = null;

/** The published library, parsed once per version. */
async function loadCatalog(bucket: R2Bucket): Promise<Catalog | null> {
  const known = cached?.bucket === bucket ? cached : null;
  if (known && Date.now() - known.at < CATALOG_TTL_MS) return known.catalog;
  const object = await bucket.get(CATALOG_KEY, known ? { onlyIf: { etagDoesNotMatch: known.etag } } : {});
  if (!object) return null;
  if (!('body' in object)) {
    if (known) known.at = Date.now();
    return known?.catalog ?? null;
  }
  const catalog = await object.json<Catalog>();
  cached = { bucket, at: Date.now(), etag: object.etag, catalog };
  return catalog;
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const notFound = (error = 'Not found') => json({ error }, 404);

/** One `bytes=` range as offsets; null when there is none to honour, 'bad' when it lies outside the file. */
export function parseRange(header: string | null, size: number): { offset: number; length: number } | null | 'bad' {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const length = Math.min(Number(match[2]), size);
    return length > 0 ? { offset: size - length, length } : 'bad';
  }
  const offset = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (offset >= size) return 'bad';
  return end < offset ? null : { offset, length: end - offset + 1 };
}

async function stream(request: Request, bucket: R2Bucket, { key, size, type }: CatalogEntry['audio']): Promise<Response> {
  const headers = new Headers({ 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=86400' });
  const range = parseRange(request.headers.get('Range'), size);
  if (range === 'bad') {
    headers.set('Content-Range', `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  headers.set('Content-Length', String(range ? range.length : size));
  if (range) headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`);
  const status = range ? 206 : 200;
  if (request.method === 'HEAD') return new Response(null, { status, headers });
  const object = await bucket.get(key, range ? { range } : {});
  return object ? new Response(object.body, { status, headers }) : notFound('Track file not found');
}

async function trackPart(request: Request, bucket: R2Bucket, entry: CatalogEntry, part: string): Promise<Response> {
  if (part === 'stream') return stream(request, bucket, entry.audio);
  if (part === 'lyrics') {
    const object = entry.lyrics ? await bucket.get(entry.lyrics) : null;
    return json(object ? await object.json() : NO_LYRICS);
  }
  const object = entry.cover ? await bucket.get(entry.cover) : null;
  if (!object) return notFound('No cover');
  // The URL carries the cover's file name (?v=), so a new cover is a new URL.
  return new Response(object.body, {
    headers: { 'Content-Type': object.httpMetadata?.contentType ?? 'application/octet-stream', 'Cache-Control': 'private, max-age=31536000, immutable' },
  });
}

async function handle(request: Request, env: Env): Promise<Response> {
  if (!(await isAllowed(request, env))) return json({ error: 'Forbidden' }, 403);
  if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'This site is for listening only' }, 405);

  const path = new URL(request.url).pathname.replace(/\/+$/, '');
  const catalog = await loadCatalog(env.MUSIC);
  if (!catalog) return json({ error: 'Nothing has been synced from the Mac yet' }, 503);

  if (path === '/api/tracks') return json(catalog.tracks);
  if (path === '/api/playlists') {
    return json(catalog.playlists.map(({ id, name, createdAt, trackCount }) => ({ id, name, createdAt, trackCount })));
  }
  const list = /^\/api\/playlists\/(\d+)$/.exec(path);
  if (list) {
    const found = catalog.playlists.find((p) => p.id === Number(list[1]));
    if (!found) return notFound('Playlist not found');
    const { trackIds, ...playlist } = found;
    const byId = new Map(catalog.tracks.map((track) => [track.id, track]));
    return json({ ...playlist, tracks: trackIds.flatMap((id) => byId.get(id) ?? []) });
  }
  const part = /^\/api\/tracks\/(\d+)\/(stream|cover|lyrics)$/.exec(path);
  if (part) {
    const entry = catalog.files[part[1]];
    return entry ? trackPart(request, env.MUSIC, entry, part[2]) : notFound('Track not found');
  }
  return notFound();
}

export default {
  async fetch(request, env) {
    let response: Response;
    try {
      response = await handle(request, env);
    } catch (e) {
      console.error(e);
      response = json({ error: 'Internal server error' }, 500);
    }
    response.headers.set('X-Content-Type-Options', 'nosniff');
    return response;
  },
} satisfies ExportedHandler<Env>;
