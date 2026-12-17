import { useEffect, useState } from 'react';

/** Tell whoever shows a track's lyrics that they changed (edited, searched again, metadata changed). */
const listeners = new Set<(trackId: number) => void>();

export function lyricsChanged(trackId: number): void {
  for (const listener of listeners) listener(trackId);
}

/** A number that goes up each time this track's lyrics change; use it as an effect dependency to reload. */
export function useLyricsRevision(trackId: number | null): number {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const listener = (id: number) => {
      if (id === trackId) setRevision((r) => r + 1);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [trackId]);
  return revision;
}
