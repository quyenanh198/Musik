import { useEffect, useId, useRef, useState } from 'react';
import { lensMap } from '../lens';

/** Only Chromium applies an SVG filter to what is behind an element; elsewhere the glass is frosted without the bend. */
const CAN_BEND = typeof navigator !== 'undefined' && 'userAgentData' in navigator;

interface Props {
  className?: string;
  /** Width in px of the curved rim that bends the picture behind it. */
  rim: number;
  /** How far, in px, the outermost edge shifts that picture. */
  bend: number;
  /** Frosting in px, applied before the bend. */
  blur: number;
}

/**
 * A sheet of glass filling its (positioned) parent, behind the parent's content. It is a layer of its own because a
 * backdrop-filter on the parent would trap the fixed dialogs inside it.
 */
export function Glass({ className = '', rim, bend, blur }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const id = `lens${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const [lens, setLens] = useState<{ url: string; w: number; h: number } | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || !CAN_BEND) return;
    let timer = 0;
    const observer = new ResizeObserver(() => {
      // Building the map takes a few milliseconds: once per resize, not once per frame of it.
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        const url = w && h ? lensMap(w, h, parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, rim) : null;
        setLens(url ? { url, w, h } : null);
      }, 80);
    });
    observer.observe(el);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [rim]);

  const frost = `blur(${blur}px) saturate(1.2)`;
  const filter = lens ? `${frost} url(#${id})` : frost;

  return (
    <>
      {lens && (
        <svg className="glass__defs" aria-hidden width="0" height="0">
          <filter id={id} filterUnits="userSpaceOnUse" x="0" y="0" width={lens.w} height={lens.h} colorInterpolationFilters="sRGB">
            <feImage href={lens.url} x="0" y="0" width={lens.w} height={lens.h} preserveAspectRatio="none" result="map" />
            <feDisplacementMap in="SourceGraphic" in2="map" scale={bend * 2} xChannelSelector="R" yChannelSelector="G" />
          </filter>
        </svg>
      )}
      <div ref={ref} className={`glass ${className}`} aria-hidden style={{ backdropFilter: filter, WebkitBackdropFilter: filter }} />
    </>
  );
}
