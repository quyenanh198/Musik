import { useEffect, useState } from 'react';
import { veilFor } from '../lens';

const SAMPLE = 24;

/** Brightness of a small copy of the picture. Blurring it by scaling down matches what the frosted glass shows. */
async function sampleBrightness(url: string): Promise<number[]> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SAMPLE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];
  ctx.drawImage(image, 0, 0, SAMPLE, SAMPLE);
  const { data } = ctx.getImageData(0, 0, SAMPLE, SAMPLE);
  return Array.from({ length: SAMPLE * SAMPLE }, (_, i) => 0.21 * data[i * 4] + 0.72 * data[i * 4 + 1] + 0.07 * data[i * 4 + 2]);
}

/**
 * The picture behind the glass: the cover of what is playing. It stays sharp, so there is something to see bend and
 * frost through the glass. The previous cover stays underneath while the new one fades in. The glass is tinted only as
 * much as this cover needs for the text on it to be readable.
 */
export function Backdrop({ cover }: { cover: string | null }) {
  const [covers, setCovers] = useState<string[]>(cover ? [cover] : []);
  const top = covers.at(-1) ?? null;
  if (cover !== top) setCovers(cover ? [...(top ? [top] : []), cover] : []);

  useEffect(() => {
    const root = document.documentElement.style;
    const clear = () => {
      root.removeProperty('--veil-light');
      root.removeProperty('--veil-dark');
    };
    if (!cover) return clear();
    let current = true;
    sampleBrightness(cover).then(
      (brightness) => {
        if (!current) return;
        const veil = veilFor(brightness);
        root.setProperty('--veil-light', veil.light.toFixed(3));
        root.setProperty('--veil-dark', veil.dark.toFixed(3));
      },
      () => current && clear(), // a picture that does not load: the stylesheet's safe tint
    );
    return () => {
      current = false;
    };
  }, [cover]);

  return (
    <div className="backdrop" aria-hidden>
      {covers.map((url) => (
        <div key={url} className="backdrop__art" style={{ backgroundImage: `url("${url}")` }} />
      ))}
    </div>
  );
}
