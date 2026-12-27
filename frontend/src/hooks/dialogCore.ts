// Pure accessible-name decisions for Modal/Drawer (team4 2026-12-23).
// A dialog's name should come from its visible heading via
// aria-labelledby — aria-label={title} duplicates the <h2> — and its
// description should be linked via aria-describedby so it is announced
// on open. Blank/whitespace strings count as absent (no dangling ids);
// with no usable title the dialog falls back to a generic aria-label.

export interface DialogNameAttrs {
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}

const usable = (s?: string): s is string => typeof s === 'string' && s.trim().length > 0;

export function dialogNameAttrs(
  title: string | undefined,
  description: string | undefined,
  titleId: string,
  descriptionId: string,
): DialogNameAttrs {
  const attrs: DialogNameAttrs = {};
  if (usable(title)) attrs['aria-labelledby'] = titleId;
  else attrs['aria-label'] = 'Dialog';
  if (usable(description)) attrs['aria-describedby'] = descriptionId;
  return attrs;
}

export function dialogHasTitle(title?: string): boolean {
  return usable(title);
}

export function dialogHasDescription(description?: string): boolean {
  return usable(description);
}

// Title FSI/PDI-isolated (fe0953) so an RTL dialog title cannot pull
// the fixed "Close modal:" head into its run and reorder the label.
export function dialogCloseLabel(kind: 'modal' | 'drawer', title?: string): string {
  return usable(title) ? `Close ${kind}: \u2068${title.trim()}\u2069` : `Close ${kind}`;
}
