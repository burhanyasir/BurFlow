// Chat language options for the "Chat on your website" editor.
// Exactly the locales the widget UI ships (engine/packages/widget
// i18n LOCALES, 26) — a control that cannot take effect must not be
// offered. 'auto' clears the widget-config locale: the widget then
// follows each visitor's language (owner Settings language applies
// server-side when set). Arabic and Urdu are the RTL locales and are
// labelled as such so the selector is findable (2026-12-30: no
// Arabic/Urdu/RTL selector was visible anywhere in the dashboard
// chat editor; Settings buried ar/ur in a partial list).
export const WIDGET_LOCALE_OPTIONS = [
  { value: 'auto', label: 'Auto — visitor language' },
  { value: 'en', label: 'English' },
  { value: 'ar', label: 'Arabic — right-to-left (RTL)' },
  { value: 'ur', label: 'Urdu — right-to-left (RTL)' },
  { value: 'bg', label: 'Bulgarian' },
  { value: 'hr', label: 'Croatian' },
  { value: 'cs', label: 'Czech' },
  { value: 'da', label: 'Danish' },
  { value: 'nl', label: 'Dutch' },
  { value: 'et', label: 'Estonian' },
  { value: 'fi', label: 'Finnish' },
  { value: 'fr', label: 'French' },
  { value: 'de', label: 'German' },
  { value: 'el', label: 'Greek' },
  { value: 'hu', label: 'Hungarian' },
  { value: 'ga', label: 'Irish' },
  { value: 'it', label: 'Italian' },
  { value: 'lv', label: 'Latvian' },
  { value: 'lt', label: 'Lithuanian' },
  { value: 'mt', label: 'Maltese' },
  { value: 'pl', label: 'Polish' },
  { value: 'pt', label: 'Portuguese' },
  { value: 'ro', label: 'Romanian' },
  { value: 'sk', label: 'Slovak' },
  { value: 'sl', label: 'Slovenian' },
  { value: 'es', label: 'Spanish' },
  { value: 'sv', label: 'Swedish' },
] as const;

export type WidgetLocaleChoice = typeof WIDGET_LOCALE_OPTIONS[number]['value'];

const RTL_LOCALES = new Set(['ar', 'ur']);

export function isRtlWidgetLocale(value: string | null | undefined): boolean {
  return !!value && RTL_LOCALES.has(value.trim().toLowerCase());
}

/** Stored config locale -> selector value; anything unknown is Auto. */
export function widgetLocaleChoice(value: unknown): WidgetLocaleChoice {
  if (typeof value !== 'string') return 'auto';
  const clean = value.trim().toLowerCase();
  return WIDGET_LOCALE_OPTIONS.some(o => o.value === clean)
    ? clean as WidgetLocaleChoice
    : 'auto';
}

export function widgetLocaleLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  const clean = value.trim().toLowerCase();
  return WIDGET_LOCALE_OPTIONS.find(o => o.value === clean)?.label ?? null;
}
