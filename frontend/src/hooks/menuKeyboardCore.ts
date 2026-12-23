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
 * Index to re-home focus to when the focused menu item unmounts while
 * the menu stays open (e.g. the bell inbox refreshes under the user and
 * the focused item was resolved). Focus otherwise drops to <body> and
 * the keyboard user silently restarts from the top of the page. The
 * item that slid into the old slot takes focus, clamped to the new
 * last item; null when nothing is left (caller re-homes to the
 * trigger) or when nothing was focused (never invent a target).
 */
export function menuRehomeIndex(prevIndex: number, nextCount: number): number | null {
  if (prevIndex < 0 || nextCount <= 0) return null;
  return Math.min(prevIndex, nextCount - 1);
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

/**
 * Disabled-aware variants for menus whose items can be disabled
 * (Dropdown items, PopoverItem, WorkspaceSwitcher entries). Same APG
 * contract as nextMenuIndex/menuOpenFocusIndex, but focus only ever
 * lands on an enabled item: arrows step over disabled items and wrap,
 * Home/End mean first/last ENABLED. null when the key is not menu
 * navigation or no item is enabled.
 */
export function nextEnabledMenuIndex(
  key: string,
  currentIndex: number,
  enabled: boolean[],
): number | null {
  const first = enabled.indexOf(true);
  if (first < 0) return null;
  const last = enabled.lastIndexOf(true);
  switch (key) {
    case 'Home':
      return first;
    case 'End':
      return last;
    case 'ArrowDown': {
      if (currentIndex < 0) return first;
      for (let step = 1; step <= enabled.length; step++) {
        const idx = (currentIndex + step) % enabled.length;
        if (enabled[idx]) return idx;
      }
      return null;
    }
    case 'ArrowUp': {
      if (currentIndex < 0) return last;
      for (let step = 1; step <= enabled.length; step++) {
        const idx = (currentIndex - step + enabled.length) % enabled.length;
        if (enabled[idx]) return idx;
      }
      return null;
    }
    default:
      return null;
  }
}

/**
 * Index to focus when ArrowDown/ArrowUp on the trigger opens a menu
 * with possibly-disabled items: first enabled for Down, last enabled
 * for Up (APG). Enter/Space keep the native button toggle and focus
 * stays on the trigger, so they return null here.
 */
export function menuOpenEnabledIndex(key: string, enabled: boolean[]): number | null {
  if (key === 'ArrowDown') {
    const idx = enabled.indexOf(true);
    return idx < 0 ? null : idx;
  }
  if (key === 'ArrowUp') {
    const idx = enabled.lastIndexOf(true);
    return idx < 0 ? null : idx;
  }
  return null;
}
