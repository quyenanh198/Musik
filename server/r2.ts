import { AwsV4Signer } from 'aws4fetch';

export interface R2Config {
  /** `https://<account id>.r2.cloudflarestorage.com` */
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface R2Client {
  /** Every key in the bucket. */
  list(): Promise<Set<string>>;
  put(key: string, body: Blob | string, type: string): Promise<void>;
  delete(key: string): Promise<void>;
}

const unescapeXml = (text: string) =>
  text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** The three S3 calls the sync needs. `timeoutMs` covers one whole request, the upload of a large file included. */
export function createR2Client(config: R2Config, fetchImpl: typeof fetch = fetch, timeoutMs = 15 * 60_000): R2Client {
  const base = `${config.endpoint.replace(/\/+$/, '')}/${encodeURIComponent(config.bucket)}`;

  const send = async (method: string, url: string, body?: Blob | string, type?: string): Promise<Response> => {
    const signed = await new AwsV4Signer({
      method,
      url,
      headers: type ? { 'Content-Type': type } : {},
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      service: 's3',
      region: 'auto',
    }).sign();
    const res = await fetchImpl(signed.url, { method, headers: signed.headers, body, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) {
      const code = /<Code>([^<]+)<\/Code>/.exec(await res.text().catch(() => ''))?.[1];
      throw new Error(`R2 ${method} failed: ${res.status}${code ? ` ${code}` : ''}`);
    }
    return res;
  };

  return {
    async list() {
      const keys = new Set<string>();
      let token: string | undefined;
      do {
        const query = new URLSearchParams({ 'list-type': '2' });
        if (token) query.set('continuation-token', token);
        const xml = await (await send('GET', `${base}?${query}`)).text();
        for (const [, key] of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) keys.add(unescapeXml(key));
        const next = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1];
        token = next ? unescapeXml(next) : undefined;
      } while (token);
      return keys;
    },
    async put(key, body, type) {
      await (await send('PUT', `${base}/${key}`, body, type)).body?.cancel();
    },
    async delete(key) {
      await (await send('DELETE', `${base}/${key}`)).body?.cancel();
    },
  };
}
