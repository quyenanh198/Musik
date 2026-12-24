import { useMemo } from 'react';
import type { Track } from '../../shared/types';
import { coverOf } from '../art';
import { useI18n } from '../I18nProvider';
import { usePlayer } from '../player/PlayerProvider';
import { IconPlay } from './Icons';

const SHOWN = 10;
/** With fewer tracks than this the shelf would only repeat the list below it. */
const MIN_TRACKS = 6;

/** The newest tracks as a row of cover cards; a card plays from that track on. */
export function RecentShelf({ tracks }: { tracks: Track[] }) {
  const player = usePlayer();
  const { t } = useI18n();
  const recent = useMemo(
    () => [...tracks].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id).slice(0, SHOWN),
    [tracks],
  );
  if (tracks.length < MIN_TRACKS) return null;

  return (
    <section className="shelf" aria-labelledby="shelf-title">
      <h2 id="shelf-title">{t('library.recent')}</h2>
      <ul className="shelf__row">
        {recent.map((track, i) => (
            <li key={track.id}>
              <button className="card" onClick={() => player.playQueue(recent, i)} aria-label={t('list.playNamed', { title: track.title })}>
                <span className="card__art">
                  <img src={coverOf(track)} alt="" loading="lazy" />
                  <span className="card__play" aria-hidden>
                    <IconPlay size={16} />
                  </span>
                </span>
                <span className="card__title">{track.title}</span>
                <span className="card__artist muted">{track.artist || t('common.unknownArtist')}</span>
              </button>
            </li>
        ))}
      </ul>
    </section>
  );
}
