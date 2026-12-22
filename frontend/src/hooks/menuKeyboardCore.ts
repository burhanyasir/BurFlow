// Pure keyboard logic for menu-button popups (APG menu pattern), kept
// DOM-free so it is unit-testable without rendering — same split as
// focusTrapCore. The component owns focus(); this only decides where.

/**
 * Index to focus for a navigation key inside an open menu, or null when
 * the key is not menu navigation (Tab, typing, Escape — caller handles).
 * Arrows wrap; Home/End jump. currentIndex -1 means no item is focused.
 */
export function nextMenuIndex(key: string, currentIndex: number, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowDown':
      return currentIndex < 0 ? 0 : (currentIndex + 1) % count;
    case 'ArrowUp':
      return currentIndex < 0 ? count - 1 : (currentIndex - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

/**
 * Index to focus when ArrowDown/ArrowUp on the trigger opens the menu.
 * These menus are single-choice (menuitemradio), so opening lands on the
 * current value rather than first/last; when the current value is not
 * among the options, Down enters at first and Up at last (APG).
 */
export function menuOpenFocusIndex(key: string, currentIndex: number, count: number): number | null {
  if (count <= 0) return null;
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return null;
  if (currentIndex >= 0 && currentIndex < count) return currentIndex;
  return key === 'ArrowDown' ? 0 : count - 1;
}
