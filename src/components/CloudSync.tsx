import { useCallback, useEffect, useState } from 'react';
import type { CloudStatus } from '../../shared/catalog';
import { api } from '../api';
import { useI18n } from '../I18nProvider';

const POLL_MS = 30_000;
const POLL_RUNNING_MS = 2_000;

/** State of the mirror on Cloudflare and a button to sync now; nothing when the server has no bucket set up. */
export function CloudSync() {
  const { t, lang } = useI18n();
  const [status, setStatus] = useState<CloudStatus | null>(null);
  const running = status?.running ?? false;

  const refresh = useCallback(() => {
    api.cloudStatus().then(setStatus, () => {}); // the library itself reports a server that is down
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, running ? POLL_RUNNING_MS : POLL_MS);
    return () => clearInterval(timer);
  }, [refresh, running]);

  if (!status?.configured) return null;

  const text = running
    ? status.pending > 0 ? t('cloud.uploading', { n: status.pending }) : t('cloud.checking')
    : status.error ? t('cloud.waiting')
    : status.lastSyncedAt ? t('cloud.synced', { time: new Date(status.lastSyncedAt).toLocaleString(lang) })
    : t('cloud.never');

  return (
    <div className="cloud-sync" title={status.error ?? undefined}>
      <span className="muted" role="status">{text}</span>
      <button className="btn btn--ghost" onClick={() => api.syncCloud().then(setStatus, () => {})} disabled={running}>
        {t('cloud.syncNow')}
      </button>
    </div>
  );
}
