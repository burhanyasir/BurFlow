/**
 * Per-browser display preferences (Settings → Accessibility).
 *
 * These are device-local by design: contrast, text size, motion and
 * rendering-cost choices belong to the person at this screen, not to the
 * workspace, so they persist in localStorage and apply immediately via
 * data attributes on <html> (see styles/accessibility.css). Nothing here
 * is sent to the API.
 */
export interface DisplayPreferences {
  /** Minimise animation/transition and disable smooth scrolling. */
  reduceMotion: boolean;
  /** Darker secondary text/accent and underlined inline links. */
  highContrast: boolean;
  /** Scale root font size up so rem-based UI grows. */
  largeText: boolean;
  /** Thick, always-visible keyboard focus outline. */
  strongFocus: boolean;
  /** Drop blur/shadow/filter effects to cut rendering cost. */
  reduceEffects: boolean;
}

export const DISPLAY_PREFERENCES_KEY = 'burflow-display-preferences';

export const DEFAULT_DISPLAY_PREFERENCES: Readonly<DisplayPreferences> = Object.freeze({
  reduceMotion: false,
  highContrast: false,
  largeText: false,
  strongFocus: false,
  reduceEffects: false,
});

const KEYS = Object.keys(DEFAULT_DISPLAY_PREFERENCES) as Array<keyof DisplayPreferences>;

/** Coerce untrusted input (stored JSON, older versions) into a full set. */
export function normalizeDisplayPreferences(
  input: unknown,
  defaults: DisplayPreferences = { ...DEFAULT_DISPLAY_PREFERENCES },
): DisplayPreferences {
  const out: DisplayPreferences = { ...defaults };
  if (input && typeof input === 'object') {
    const record = input as Record<string, unknown>;
    for (const key of KEYS) {
      if (typeof record[key] === 'boolean') out[key] = record[key];
    }
  }
  return out;
}

export function parseDisplayPreferences(
  raw: string | null | undefined,
  defaults?: DisplayPreferences,
): DisplayPreferences {
  if (!raw) return normalizeDisplayPreferences(null, defaults);
  try {
    return normalizeDisplayPreferences(JSON.parse(raw), defaults);
  } catch {
    return normalizeDisplayPreferences(null, defaults);
  }
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function browserStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // storage can throw in private/blocked contexts
  }
}

export function loadDisplayPreferences(
  storage: StorageLike | null = browserStorage(),
  defaults?: DisplayPreferences,
): DisplayPreferences {
  try {
    return parseDisplayPreferences(storage?.getItem(DISPLAY_PREFERENCES_KEY), defaults);
  } catch {
    return normalizeDisplayPreferences(null, defaults);
  }
}

export function saveDisplayPreferences(
  prefs: DisplayPreferences,
  storage: StorageLike | null = browserStorage(),
): void {
  try {
    storage?.setItem(DISPLAY_PREFERENCES_KEY, JSON.stringify(normalizeDisplayPreferences(prefs)));
  } catch {
    // Non-fatal: the preference still applies for this session.
  }
}

export function updateDisplayPreference(
  prefs: DisplayPreferences,
  key: keyof DisplayPreferences,
  value: boolean,
): DisplayPreferences {
  return { ...normalizeDisplayPreferences(prefs), [key]: value };
}

interface RootLike {
  dataset: Record<string, string | undefined>;
}

/** Reflect preferences as data attributes the stylesheet keys off. */
export function applyDisplayPreferences(
  prefs: DisplayPreferences,
  root: RootLike | null = typeof document !== 'undefined' ? document.documentElement : null,
): void {
  if (!root) return;
  const p = normalizeDisplayPreferences(prefs);
  root.dataset.reduceMotion = String(p.reduceMotion);
  root.dataset.highContrast = String(p.highContrast);
  root.dataset.largeText = String(p.largeText);
  root.dataset.strongFocus = String(p.strongFocus);
  root.dataset.reduceEffects = String(p.reduceEffects);
}

/**
 * Load + apply before first paint. When the user has never chosen, the OS
 * reduced-motion setting seeds that one default; an explicit stored
 * choice always wins over the OS value.
 */
export function initDisplayPreferences(): DisplayPreferences {
  const systemReduceMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const prefs = loadDisplayPreferences(browserStorage(), {
    ...DEFAULT_DISPLAY_PREFERENCES,
    reduceMotion: systemReduceMotion,
  });
  applyDisplayPreferences(prefs);
  return prefs;
}
