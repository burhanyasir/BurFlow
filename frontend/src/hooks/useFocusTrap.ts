import { useEffect, type RefObject } from 'react';
import { activateFocusTrap } from './focusTrapCore';

export function useFocusTrap(ref: RefObject<HTMLElement | null>, active = true) {
  useEffect(() => {
    if (!active || !ref.current) return;
    return activateFocusTrap(ref.current);
  }, [ref, active]);
}
