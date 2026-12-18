/**
 * LRC lyrics: `[mm:ss.xx]line`. One line may carry several stamps (a repeated chorus), an `[offset:±ms]` tag moves
 * every stamp (positive = lyrics appear earlier, as in the LRC convention), and other `[tag:value]` headers
 * (`[ar:]`, `[ti:]`…) are ignored.
 */
export interface LyricLine {
  /** Seconds from the start of the track. */
  time: number;
  text: string;
}

const STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const HEADER = /^\[[a-z#]+:[^\]]*\]$/i;

/** Lines in time order, or null when the text has no time stamps (plain lyrics). */
export function parseLrc(text: string): LyricLine[] | null {
  let offset = 0;
  const lines: LyricLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const off = /^\[offset:\s*([+-]?\d+)\s*\]$/i.exec(line);
    if (off) {
      offset = Number(off[1]) / 1000;
      continue;
    }
    const stamps: number[] = [];
    STAMP.lastIndex = 0;
    let match: RegExpExecArray | null;
    let end = 0;
    while ((match = STAMP.exec(line)) && match.index === end) {
      const frac = match[3] ? Number(match[3]) / 10 ** match[3].length : 0;
      stamps.push(Number(match[1]) * 60 + Number(match[2]) + frac);
      end = STAMP.lastIndex;
    }
    if (stamps.length === 0) continue; // headers, blank lines, stray text
    const rest = line.slice(end).trim();
    if (HEADER.test(rest)) continue;
    for (const time of stamps) lines.push({ time, text: rest });
  }
  if (lines.length < 2) return null;
  for (const l of lines) l.time = Math.max(0, l.time - offset);
  return lines.sort((a, b) => a.time - b.time);
}

/** The text without stamps or headers, for showing synced lyrics as plain text. */
export function lrcToPlain(text: string): string {
  const lines = parseLrc(text);
  if (!lines) return text.trim();
  return lines.map((l) => l.text).join('\n').trim();
}

/** Index of the line being sung at `seconds` (the last one that has started), or -1 before the first. */
export function activeLine(lines: readonly LyricLine[], seconds: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= seconds) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** `[mm:ss.xx]` for a time in seconds. */
export function formatStamp(seconds: number): string {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return `[${String(m).padStart(2, '0')}:${rest.toFixed(2).padStart(5, '0')}]`;
}

/** How far into the line being sung the song is, as the next line's fade-in: 0 until 40% through, then up to 1. */
export function approachOf(lines: LyricLine[], active: number, time: number): number {
  const next = lines[active + 1];
  if (!next) return 0;
  const start = active < 0 ? Math.max(0, next.time - 4) : lines[active].time;
  const span = next.time - start;
  if (span <= 0) return 1;
  const through = (time - start) / span;
  return Math.min(1, Math.max(0, (through - 0.4) / 0.6));
}
