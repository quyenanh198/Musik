import type { Lyrics, Playlist, Track } from './types.js';

/**
 * What the Mac publishes to Cloudflare R2 for the listen-only site (server/cloudSync.ts writes it, cloud/worker.ts
 * reads it). Every other object in the bucket is immutable, so replacing this one file switches the site to the new
 * library in one step.
 */
export const CATALOG_KEY = 'catalog.json';

export interface CatalogFile {
  /** Object key in the bucket. */
  key: string;
  size: number;
  type: string;
}

export interface CatalogEntry {
  audio: CatalogFile;
  cover: string | null;
  lyrics: string | null;
}

export interface Catalog {
  version: 1;
  syncedAt: string;
  /** Newest first, exactly as GET /api/tracks answers. */
  tracks: Track[];
  playlists: (Playlist & { trackIds: number[] })[];
  /** Where the bytes of each track are, by track id. */
  files: Record<string, CatalogEntry>;
}

export const NO_LYRICS: Lyrics = { source: 'none', synced: null, plain: null, offsetMs: 0 };

/** State of the sync on the Mac, for its sidebar. */
export interface CloudStatus {
  configured: boolean;
  running: boolean;
  /** Files still to upload in the current run. */
  pending: number;
  lastSyncedAt: string | null;
  error: string | null;
}
