import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/**
 * The pill-shaped page switcher. A dark thumb sits behind the current page and slides to the next one; it is placed
 * by measuring the button marked `aria-current="page"`, so labels of any length work.
 */
export function NavPills({ active, children }: { active: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null);

  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const measure = () => {
      const button = row.querySelector<HTMLElement>('[aria-current="page"]');
      const next = button ? { x: button.offsetLeft, w: button.offsetWidth } : null;
      setThumb((old) => (old?.x === next?.x && old?.w === next?.w ? old : next));
    };
    measure();
    // Labels change width with the language, the font and the playlist counts.
    const observer = new ResizeObserver(measure);
    for (const child of row.children) observer.observe(child);
    return () => observer.disconnect();
  }, [active, children]);

  // On a narrow screen the row scrolls: keep the page just opened in view.
  useLayoutEffect(() => {
    ref.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);

  return (
    <div className="pills" ref={ref}>
      {thumb && <span className="pills__thumb" aria-hidden style={{ width: thumb.w, transform: `translateX(${thumb.x}px)` }} />}
      {children}
    </div>
  );
}
