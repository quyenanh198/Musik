/**
 * Tracks pulled from YouTube carry the video title as their only tag: "Đen - Mười Năm ft. Ngọc Linh (M/V) (Lộn Xộn 3)",
 * "Da LAB - Thanh Xuân (Official Music Video)", "Vietsub｜｜ Yêu em…". These helpers turn that into an artist and a
 * title a person would write, and into the bare words a lyrics search needs.
 */

/** Words that mark a bracket as video packaging rather than part of the song's name. */
const NOISE =
  /\b(official|music\s*video|lyrics?|lyric\s*video|audio|visuali[sz]er|m\/?v|mv|video|vietsub|engsub|kara(?:oke)?|hd|4k|prod\.?|produced|live\s*session|teaser|full|w\/)\b|lyrics|tiktok/i;

const BRACKETS = /\s*[([【《〔「『]([^)\]】》〕」』]*)[)\]】》〕」』]/g;

const QUOTES = /[‘’“”«»＂"]/g;
const DASH = /\s+[-–—]\s+/;

/**
 * Drop video packaging: "(Official MV)", "[Lyric Video]", "【…MV】", "｜ Official Music Video ｜ channel", "- Official
 * Visualizer". Meaningful brackets like "(Lộn Xộn 3)" or "(Remix)" stay.
 */
export function stripNoise(title: string): string {
  let out = title.replace(QUOTES, ' ').replace(BRACKETS, (whole, inner: string) => (NOISE.test(inner) ? '' : whole));
  // Bars split "Artist ｜ Title ｜ Official MV ｜ channel". When the first part is already "Artist - Title" the rest is
  // channel or packaging; otherwise the first two parts that are not packaging are the song.
  const bars = out.split(/\s*[|｜]+\s*/).filter((part) => part.trim());
  if (bars.length > 1) out = DASH.test(bars[0]) ? bars[0] : bars.filter((part) => !NOISE.test(part)).slice(0, 2).join(' - ');
  out = out
    .split(DASH)
    .filter((part, i) => i === 0 || !NOISE.test(part))
    .join(' - ');
  return out.replace(/\s{2,}/g, ' ').trim();
}

const FEAT = /\s+(?:ft\.?|feat\.?|featuring)\s+/i;

/** The first named artist: "Đen ft. Ngọc Linh" → "Đen", "Đen x Chi Pu x Lynk Lee" → "Đen". */
export function mainArtist(artist: string): string {
  return artist.split(FEAT)[0].split(/\s+(?:x|&|and|vs\.?)\s+|,\s*/i)[0].trim();
}

export interface TitleSuggestion {
  title: string;
  artist: string;
}

/**
 * "Artist - Title" is by far the common YouTube shape, so the part before the dash is the artist unless the
 * current artist tag says otherwise. Returns null when there is nothing better to suggest.
 */
export function suggestFromTitle(rawTitle: string, currentArtist = ''): TitleSuggestion | null {
  const clean = stripNoise(rawTitle);
  const parts = clean.split(DASH);
  let title = clean;
  let artist = currentArtist.trim();
  if (parts.length >= 2) {
    const [first, ...others] = parts;
    const second = others.join(' - ');
    const known = artist.toLowerCase();
    if (known && second.toLowerCase().includes(mainArtist(known))) {
      title = first;
    } else {
      title = second;
      if (!artist) artist = first;
    }
  }
  // "Title ft. Someone" with an artist already known: keep the guest in the artist field, out of the title.
  const feat = FEAT.exec(title);
  if (feat && artist) {
    const after = title.slice(feat.index + feat[0].length);
    // "ft. Ngọc Linh (Lộn Xộn 3)": the bracket belongs to the song, not to the guest.
    const kept = after.match(BRACKETS)?.join('') ?? '';
    const guest = after.replace(BRACKETS, '').trim();
    title = `${title.slice(0, feat.index).trim()}${kept}`.trim();
    if (guest && !artist.toLowerCase().includes(guest.toLowerCase())) artist = `${artist} ft. ${guest}`;
  }
  title = title.replace(/^["'“”]+|["'“”]+$/g, '').trim();
  if (!title) return null;
  if (title === rawTitle.trim() && artist === currentArtist.trim()) return null;
  return { title, artist };
}

/** Title words for a lyrics search: no packaging, no guests, no brackets at all. */
export function searchTitle(title: string): string {
  return stripNoise(title)
    .split(FEAT)[0]
    .replace(BRACKETS, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
