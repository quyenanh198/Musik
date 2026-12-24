/**
 * How a sheet of glass with a rounded rim shifts what is behind it, at one point: a direction and a strength, each
 * -1 to 1. Zero in the flat middle, growing towards the edge, where the rim bends the picture inwards.
 */
export function lensShift(x: number, y: number, w: number, h: number, radius: number, rim: number): [number, number] {
  const r = Math.min(radius, w / 2, h / 2);
  // Signed distance to the rounded rectangle, measured from the centre of its nearest corner circle.
  const cx = x - w / 2;
  const cy = y - h / 2;
  const qx = Math.abs(cx) - (w / 2 - r);
  const qy = Math.abs(cy) - (h / 2 - r);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const depth = r - outside - Math.min(Math.max(qx, qy), 0); // distance in from the edge
  if (depth >= rim) return [0, 0];
  const t = 1 - Math.max(0, depth) / rim;
  const strength = 1 - Math.sqrt(Math.max(0, 1 - t * t)); // the slope of a quarter-round edge
  let nx = 0;
  let ny = 0;
  if (qx > 0 && qy > 0) {
    nx = qx / (outside || 1);
    ny = qy / (outside || 1);
  } else if (qx > qy) nx = 1;
  else ny = 1;
  return [-Math.sign(cx) * nx * strength, -Math.sign(cy) * ny * strength];
}

/** The same shift for every pixel, as an image for feDisplacementMap (red = x, green = y, 128 = none). */
export function lensMap(w: number, h: number, radius: number, rim: number): string | null {
  const scale = w * h > 400_000 ? 0.5 : 1; // a large pane does not need a map at full size
  const mw = Math.max(1, Math.round(w * scale));
  const mh = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = mw;
  canvas.height = mh;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const image = ctx.createImageData(mw, mh);
  for (let j = 0, n = 0; j < mh; j++) {
    for (let i = 0; i < mw; i++, n += 4) {
      const [dx, dy] = lensShift((i + 0.5) / scale, (j + 0.5) / scale, w, h, radius, rim);
      image.data[n] = 128 + dx * 127;
      image.data[n + 1] = 128 + dy * 127;
      image.data[n + 2] = 128;
      image.data[n + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas.toDataURL();
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * How much tint the glass needs so text on it stays readable over a picture: as little as possible. Takes the
 * brightness (0-255) of the picture's pixels; its darkest parts decide for dark text, its brightest for light text.
 */
export function veilFor(brightness: number[]): { light: number; dark: number } {
  const sorted = [...brightness].sort((a, b) => a - b);
  if (sorted.length === 0) return { light: 0.5, dark: 0.5 };
  const low = sorted[Math.floor(sorted.length * 0.1)];
  const high = sorted[Math.floor(sorted.length * 0.9)];
  return {
    light: clamp(Math.max(0, 168 - low) / Math.max(1, 250 - low), 0.24, 0.68),
    dark: clamp((high - 68) / Math.max(1, high - 18), 0.26, 0.8),
  };
}
