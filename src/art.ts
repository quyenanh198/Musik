import type { Track } from '../shared/types';
import { api } from './api';

/** Colour pairs (hue of the light side, hue of the deep side) that stay lively under tinted glass. */
const PALETTES = [
  [28, 338], [195, 262], [42, 12], [168, 218], [318, 262], [205, 172], [350, 28], [262, 205], [88, 168], [14, 296],
] as const;

function randomFrom(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const cache = new Map<number, string>();

/**
 * A picture for a track that has no cover: folds of coloured silk, always the same for the same track. An SVG data
 * URL, sharp at any size, so it serves as thumbnail and as the backdrop alike.
 */
export function trackArt(id: number): string {
  const known = cache.get(id);
  if (known) return known;
  const random = randomFrom(Math.imul(id, 2654435761));
  const between = (lo: number, hi: number) => lo + random() * (hi - lo);
  const [from, to] = PALETTES[Math.floor(random() * PALETTES.length)];
  const turn = ((to - from + 540) % 360) - 180; // the short way round the colour wheel
  const hue = (t: number) => Math.round((from + turn * t + 360) % 360);

  const FOLDS = 7;
  let defs = `<linearGradient id="b" x2="1" y2="1"><stop stop-color="hsl(${hue(0)} 82% 84%)"/><stop offset="1" stop-color="hsl(${hue(0.3)} 68% 66%)"/></linearGradient>`;
  let folds = '';
  const phase = between(0, 6);
  for (let i = 0; i < FOLDS; i++) {
    const t = i / (FOLDS - 1);
    const y = 90 + i * 78;
    const swing = between(50, 120);
    const point = (x: number) => (y + Math.sin(phase + i * 0.55 + x / 210) * swing - x * 0.12).toFixed(0);
    const line = `M-20 ${point(-20)}C120 ${point(90)} 190 ${point(200)} 300 ${point(300)}S500 ${point(480)} 620 ${point(620)}V640H-20Z`;
    // Bright along the crest and dark in the fold: that edge is what the glass bends.
    defs += `<linearGradient id="f${i}" x1="${between(0, 0.4).toFixed(2)}" x2="${between(0.6, 1).toFixed(2)}" y2="1"><stop stop-color="hsl(${hue(t)} 80% ${Math.round(80 - t * 16)}%)"/><stop offset=".35" stop-color="hsl(${hue(t + 0.1)} 66% ${Math.round(60 - t * 12)}%)"/><stop offset="1" stop-color="hsl(${hue(t + 0.2)} 58% ${Math.round(40 - t * 12)}%)"/></linearGradient>`;
    // Two wide, faint strokes under the fold read as its shadow on the one behind.
    folds += `<path d="${line}" fill="none" stroke="hsl(${hue(t + 0.3)} 70% 18%)" stroke-opacity=".09" stroke-width="34"/><path d="${line}" fill="none" stroke="hsl(${hue(t + 0.3)} 70% 18%)" stroke-opacity=".13" stroke-width="14"/><path d="${line}" fill="url(#f${i})"/>`;
  }
  const sun = `<circle cx="${between(120, 480).toFixed(0)}" cy="${between(70, 150).toFixed(0)}" r="${between(45, 80).toFixed(0)}" fill="hsl(${hue(0)} 100% 94%)"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600" preserveAspectRatio="xMidYMid slice"><defs>${defs}</defs><rect width="600" height="600" fill="url(#b)"/>${sun}${folds}</svg>`;
  const url = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  cache.set(id, url);
  return url;
}

/** What to show as a track's cover: its own image, or the drawn one. */
export const coverOf = (track: Pick<Track, 'id' | 'cover'>): string => api.coverUrl(track) ?? trackArt(track.id);
