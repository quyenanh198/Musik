export interface Track {
  id: number;
  title: string;
  artist: string;
  album: string;
  year: number | null;
  genre: string;
  /** Cover image file name (null when none); fetch via /api/tracks/:id/cover. */
  cover: string | null;
  /** Which app this track was imported from ('audioextract'), or null when uploaded here. */
  sourceApp: string | null;
  /** What lyrics are stored: 'synced' (timed), 'plain', or null (none found yet, or not looked up). */
  lyrics: 'synced' | 'plain' | null;
  /** Seconds. 0 when unknown. */
  duration: number;
  mimeType: string;
  size: number;
  createdAt: string;
}

export interface Playlist {
  id: number;
  name: string;
  trackCount: number;
  createdAt: string;
}

export interface PlaylistDetail extends Playlist {
  tracks: Track[];
}

/** Where stored lyrics came from: the file's own tags, LRCLIB, typed by the user, or nothing found. */
export type LyricsSource = 'embedded' | 'lrclib' | 'manual' | 'none';

export interface Lyrics {
  source: LyricsSource;
  /** LRC text with `[mm:ss.xx]` stamps, when timed lyrics exist. */
  synced: string | null;
  /** The words without timing. */
  plain: string | null;
  /** Shift applied when showing synced lyrics; positive shows each line later. */
  offsetMs: number;
}
