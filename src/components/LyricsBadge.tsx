import type { Track } from '../../shared/types';
import { useI18n } from '../I18nProvider';
import { IconLyrics } from './Icons';

/** A small microphone next to a track that has lyrics: solid accent when they are synced, muted when plain text. */
export function LyricsBadge({ lyrics }: { lyrics: Track['lyrics'] }) {
  const { t } = useI18n();
  if (!lyrics) return null;
  const label = lyrics === 'synced' ? t('lyrics.badgeSynced') : t('lyrics.badgePlain');
  return (
    <span className={`lyrics-badge lyrics-badge--${lyrics}`} title={label} role="img" aria-label={label}>
      <IconLyrics size={13} />
    </span>
  );
}
