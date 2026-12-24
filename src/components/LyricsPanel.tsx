import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Lyrics, Track } from '../../shared/types';
import { activeLine, approachOf, formatStamp, parseLrc, type LyricLine } from '../../shared/lrc';
import { api } from '../api';
import { useI18n } from '../I18nProvider';
import { lyricsChanged, useLyricsRevision } from '../lyricsBus';
import { LISTEN_ONLY } from '../mode';
import { usePlayer, usePlayerTime } from '../player/PlayerProvider';
import { useToast } from '../toasts';
import { useDialogFocus } from '../useDialogFocus';
import { IconEdit } from './Icons';

/** After the user scrolls the lyrics themselves, leave the scroll alone this long before following the song again. */
const HANDS_OFF_MS = 4000;
const OFFSET_STEP_MS = 500;

/**
 * Lyrics of the current track for the Now Playing sheet. Synced lyrics follow the song: the line being sung is
 * highlighted and kept in view, and a click on a line plays from there. Plain lyrics are shown as text.
 */
export function LyricsPanel({ track, toolsSlot }: { track: Track; toolsSlot?: HTMLElement | null }) {
  const { t } = useI18n();
  const notify = useToast();
  const revision = useLyricsRevision(track.id);
  const [loaded, setLoaded] = useState<{ id: number; lyrics: Lyrics | null; error: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  /** Whether the timing / search / edit controls are out. */
  const [tuning, setTuning] = useState(false);
  /** The timing shift the user is adjusting; until they touch it, the stored one applies. */
  const [offset, setOffset] = useState<{ id: number; ms: number } | null>(null);
  const offsetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .getLyrics(track.id)
      .then((lyrics) => alive && setLoaded({ id: track.id, lyrics, error: null }))
      .catch((e: Error) => alive && setLoaded({ id: track.id, lyrics: null, error: e.message }));
    return () => {
      alive = false;
    };
  }, [track.id, revision]);

  useEffect(() => () => {
    if (offsetTimer.current) clearTimeout(offsetTimer.current);
  }, []);

  const current = loaded?.id === track.id ? loaded : null;
  const lyrics = current?.lyrics ?? null;
  const error = current?.error ?? null;
  const offsetMs = offset?.id === track.id ? offset.ms : (lyrics?.offsetMs ?? 0);
  const synced = lyrics?.synced ?? null;
  const lines = useMemo(() => (synced ? parseLrc(synced) : null), [synced]);

  const searchAgain = async () => {
    setBusy(true);
    try {
      const found = await api.searchLyrics(track.id);
      setLoaded({ id: track.id, lyrics: found, error: null });
      notify(found.source === 'none' ? t('lyrics.notFound', { title: track.title }) : t('lyrics.found'));
    } catch (e) {
      notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  /** Shift the timing now, save it a moment after the last click. */
  const nudge = (delta: number) => {
    const next = offsetMs + delta;
    setOffset({ id: track.id, ms: next });
    if (offsetTimer.current) clearTimeout(offsetTimer.current);
    offsetTimer.current = setTimeout(() => {
      api.setLyricsOffset(track.id, next).catch((e: Error) => notify(e.message, 'error'));
    }, 600);
  };

  const SOURCE_KEY = { embedded: 'lyrics.source.embedded', lrclib: 'lyrics.source.lrclib', manual: 'lyrics.source.manual' } as const;
  const source = lyrics && lyrics.source !== 'none' ? t(SOURCE_KEY[lyrics.source]) : null;

  // Day to day only the source and an "Edit" switch show; the timing and search controls appear while editing.
  const tools = lyrics && (
    <div className={`lyrics__tools${tuning ? ' lyrics__tools--open' : ''}`}>
      {source && !tuning && <span className="muted lyrics__source">{source}</span>}
      {tuning && lines && (
        <span className="lyrics__offset" role="group" aria-label={t('lyrics.offset', { s: (offsetMs / 1000).toFixed(1) })}>
          {/* Big steps for a music-video rip whose intro pushes every line back by seconds. */}
          <button className="btn btn--ghost" onClick={() => nudge(-10 * OFFSET_STEP_MS)} title={t('lyrics.earlier')}>
            −5s
          </button>
          <button className="btn btn--ghost" onClick={() => nudge(-OFFSET_STEP_MS)} title={t('lyrics.earlier')}>
            −0.5
          </button>
          <span className="mono lyrics__shift">{(offsetMs >= 0 ? '+' : '') + (offsetMs / 1000).toFixed(1)}s</span>
          <button className="btn btn--ghost" onClick={() => nudge(OFFSET_STEP_MS)} title={t('lyrics.later')}>
            +0.5
          </button>
          <button className="btn btn--ghost" onClick={() => nudge(10 * OFFSET_STEP_MS)} title={t('lyrics.later')}>
            +5s
          </button>
        </span>
      )}
      {tuning && (
        <>
          <button className="btn btn--ghost" onClick={() => void searchAgain()} disabled={busy}>
            {busy ? t('lyrics.loading') : t('lyrics.search')}
          </button>
          <button className="btn btn--ghost" onClick={() => setEditing(true)}>
            {lyrics.synced || lyrics.plain ? t('lyrics.editText') : t('lyrics.add')}
          </button>
        </>
      )}
      {!LISTEN_ONLY && (
        <button className={`btn ${tuning ? '' : 'btn--ghost'} lyrics__toggle`} onClick={() => setTuning(!tuning)} aria-expanded={tuning}>
          {!tuning && <IconEdit size={15} />}
          {tuning ? t('lyrics.doneTools') : t('lyrics.editTools')}
        </button>
      )}
    </div>
  );

  return (
    <div className="lyrics">
      {error ? (
        <p className="error">{error}</p>
      ) : !lyrics ? (
        <p className="muted lyrics__status">{t('lyrics.loading')}</p>
      ) : lines ? (
        <SyncedLines lines={lines} offsetMs={offsetMs} />
      ) : lyrics.plain ? (
        <>
          <p className="muted lyrics__note">{t('lyrics.plainNote')}</p>
          <div className="lyrics__plain">{lyrics.plain}</div>
        </>
      ) : (
        <p className="muted lyrics__status">{t('lyrics.none')}</p>
      )}

      {tools && (toolsSlot ? createPortal(tools, toolsSlot) : tools)}

      {editing && lyrics && (
        <LyricsEditor
          track={track}
          lyrics={lyrics}
          onClose={() => setEditing(false)}
          onSaved={(saved) => {
            setLoaded({ id: track.id, lyrics: saved, error: null });
            setOffset(null);
            setEditing(false);
            lyricsChanged(track.id);
          }}
        />
      )}
    </div>
  );
}

/** The clock lives here only, so the rest of the sheet does not re-render several times a second. */
function SyncedLines({ lines, offsetMs }: { lines: LyricLine[]; offsetMs: number }) {
  const { t } = useI18n();
  const player = usePlayer();
  const { currentTime } = usePlayerTime();
  const shift = offsetMs / 1000;
  const active = activeLine(lines, currentTime - shift);
  const approach = approachOf(lines, active, currentTime - shift);
  const listRef = useRef<HTMLOListElement>(null);
  const handsOffUntil = useRef(0);

  useEffect(() => {
    if (active < 0 || Date.now() < handsOffUntil.current) return;
    const row = listRef.current?.children[active] as HTMLElement | undefined;
    row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [active]);

  const userScrolled = () => {
    handsOffUntil.current = Date.now() + HANDS_OFF_MS;
  };

  return (
    <ol className="lyrics__lines" ref={listRef} onWheel={userScrolled} onTouchMove={userScrolled}>
      {lines.map((line, i) => {
        const look = lineLook(i, active, approach);
        return (
        <li key={`${i}-${line.time}`} className={look.className} style={look.style}>
          <button
            type="button"
            onClick={() => {
              handsOffUntil.current = 0;
              player.seek(line.time + shift);
            }}
            title={t('lyrics.seekTo')}
            aria-current={i === active ? 'true' : undefined}
          >
            {line.text || '♪'}
          </button>
        </li>
        );
      })}
    </ol>
  );
}

/** The class and fade variables of line `i` while line `active` is sung (see .lyrics__line in styles.css). */
function lineLook(i: number, active: number, approach: number): { className: string; style: React.CSSProperties } {
  const d = Math.min(Math.abs(i - active), 6);
  const state = i === active ? ' lyrics__line--on' : i === active + 1 ? ' lyrics__line--next' : i === active - 1 ? ' lyrics__line--prev' : '';
  const past = i < active ? ' lyrics__line--past' : '';
  const style = { '--d': d, ...(i === active + 1 ? { '--p': approach.toFixed(2) } : {}) } as React.CSSProperties;
  return { className: `lyrics__line${state}${past}`, style };
}

/**
 * Type, paste or fix lyrics. "Stamp line" writes the current playback time in front of the line the cursor is on and
 * moves to the next line, so plain lyrics can be synced by listening along.
 */
function LyricsEditor({ track, lyrics, onClose, onSaved }: { track: Track; lyrics: Lyrics; onClose: () => void; onSaved: (l: Lyrics) => void }) {
  const { t } = useI18n();
  const notify = useToast();
  const { currentTime } = usePlayerTime();
  const [text, setText] = useState(lyrics.synced ?? lyrics.plain ?? '');
  const [busy, setBusy] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const dialogRef = useDialogFocus<HTMLFormElement>(onClose, busy);

  const stamp = () => {
    const area = areaRef.current;
    if (!area) return;
    const value = area.value;
    const start = value.lastIndexOf('\n', area.selectionStart - 1) + 1;
    const endIndex = value.indexOf('\n', start);
    const end = endIndex === -1 ? value.length : endIndex;
    const line = value.slice(start, end).replace(/^(\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+/, '');
    const stamped = `${formatStamp(currentTime)}${line}`;
    const next = value.slice(0, start) + stamped + value.slice(end);
    setText(next);
    const caret = Math.min(next.length, start + stamped.length + 1);
    requestAnimationFrame(() => {
      area.focus();
      area.setSelectionRange(caret, caret);
    });
  };

  const run = async (job: () => Promise<Lyrics>) => {
    setBusy(true);
    try {
      onSaved(await job());
      notify(t('lyrics.saved'));
    } catch (e) {
      notify((e as Error).message, 'error');
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <form
        ref={dialogRef}
        className="modal lyrics-editor"
        role="dialog"
        aria-modal="true"
        aria-label={t('lyrics.editorTitle', { title: track.title })}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => api.saveLyrics(track.id, text));
        }}
      >
        <div className="modal__head">
          <strong>{t('lyrics.editorTitle', { title: track.title })}</strong>
        </div>
        <div className="lyrics-editor__body">
          <p className="muted">{t('lyrics.editorHelp')}</p>
          <textarea ref={areaRef} value={text} onChange={(e) => setText(e.target.value)} rows={14} spellCheck={false} />
        </div>
        <div className="modal__foot">
          <button className="btn btn--ghost" type="button" onClick={stamp} disabled={busy}>
            ⏱ {t('lyrics.stamp')} <span className="mono muted">{formatStamp(currentTime)}</span>
          </button>
          <button className="btn btn--ghost" type="button" disabled={busy} onClick={() => void run(() => api.searchLyrics(track.id))}>
            {t('lyrics.searchAuto')}
          </button>
          <button className="btn btn--ghost" type="button" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button className="btn" type="submit" disabled={busy}>
            {busy ? t('common.saving') : t('common.save')}
          </button>
        </div>
      </form>
    </div>
  );
}
