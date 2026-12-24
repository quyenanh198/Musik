import { useEffect, useRef, type ReactNode } from 'react';
import { useI18n } from '../I18nProvider';
import { IconSettings } from './Icons';

/** The settings button and its panel. Closes on Escape and on a press outside. */
export function Preferences({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (ref.current?.open && !ref.current.contains(e.target as Node)) ref.current.open = false;
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);

  return (
    <details
      className="prefs"
      ref={ref}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !ref.current?.open) return;
        ref.current.open = false;
        ref.current.querySelector('summary')?.focus();
      }}
    >
      <summary className="icon prefs__button" title={t('prefs.title')} aria-label={t('prefs.title')}>
        <IconSettings size={18} />
      </summary>
      <div className="prefs__panel">{children}</div>
    </details>
  );
}
