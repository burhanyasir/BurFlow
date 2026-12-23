import { useEffect } from 'react';
import { lockBodyScroll } from './scrollLockCore';

/** Hold the shared refcounted body scroll lock while `active`. */
export function useBodyScrollLock(active: boolean) {
  useEffect(() => {
    if (!active) return;
    return lockBodyScroll();
  }, [active]);
}
