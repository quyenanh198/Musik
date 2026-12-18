import { useEffect, useRef } from 'react';
import { useLatest } from './useLatest';

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [href], [tabindex]:not([tabindex="-1"])';

export function useDialogFocus<T extends HTMLElement>(onClose: () => void, preventClose = false) {
  const ref = useRef<T>(null);
  const onCloseRef = useLatest(onClose);
  const preventCloseRef = useLatest(preventClose);

  useEffect(() => {
    const dialog = ref.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog) return;
    // `data-focus-self`: a dialog whose first control would otherwise light up with a focus ring on every open.
    const first =
      dialog.querySelector<HTMLElement>('[autofocus]') ??
      (dialog.hasAttribute('data-focus-self') ? dialog : dialog.querySelector<HTMLElement>(FOCUSABLE));
    requestAnimationFrame(() => first?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      // A dialog opened inside another one (lyrics editor in the Now Playing sheet) handles its own keys; the outer
      // one must not also close or trap focus.
      if (event.key === 'Escape' || event.key === 'Tab') event.stopPropagation();
      if (event.key === 'Escape' && !preventCloseRef.current) {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((item) => item.offsetParent !== null);
      if (items.length === 0) return;
      const firstItem = items[0];
      const lastItem = items[items.length - 1];
      if (event.shiftKey && document.activeElement === firstItem) {
        event.preventDefault();
        lastItem.focus();
      } else if (!event.shiftKey && document.activeElement === lastItem) {
        event.preventDefault();
        firstItem.focus();
      }
    };
    dialog.addEventListener('keydown', onKeyDown);
    return () => {
      dialog.removeEventListener('keydown', onKeyDown);
      previous?.focus();
    };
  }, [onCloseRef, preventCloseRef]);
  return ref;
}
