// Framework-free core of useFocusTrap so the trap behaviour can be
// unit-tested in jsdom without React (frontend has no test runner deps).
// Hardened team4 2026-12-22 10:32 PKT (dashboard Modal/Drawer keyboard
// audit) — see frontend/tests/a11y-focus-trap-1032.test.ts:
// 1. Focus is restored to the element that opened the dialog on cleanup
//    (previously dropped to <body>, WCAG 2.4.3).
// 2. Tab with focus outside the dialog (body, backdrop click, removed
//    control) is pulled back inside instead of walking the page behind
//    the aria-modal dialog.
// 3. Hidden controls (display:none, visibility:hidden, [hidden],
//    aria-hidden, input[type=hidden]) are never focus targets.
// 4. A dialog with no focusable children focuses its container
//    (tabIndex={-1} in Modal/Drawer) and holds Tab there.

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function isVisible(el: HTMLElement): boolean {
  if (el.closest('[hidden], [aria-hidden="true"]')) return false;
  const view = el.ownerDocument.defaultView;
  if (!view) return true;
  // Walk up: a display:none / visibility:hidden ancestor hides the control
  // even when the control itself has no inline style.
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const style = view.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    .filter(isVisible);
}

/**
 * Trap Tab focus inside `container`, focus the first focusable element
 * (or the container itself when there is none), and return a cleanup
 * function that removes the listener and restores focus to the element
 * that held it before activation.
 */
export function activateFocusTrap(container: HTMLElement): () => void {
  const doc = container.ownerDocument;
  const previouslyFocused = doc.activeElement as HTMLElement | null;

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key !== 'Tab') return;
    const focusable = getFocusableElements(container);
    if (focusable.length === 0) {
      e.preventDefault();
      container.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = doc.activeElement;
    if (!container.contains(active) || !focusable.includes(active as HTMLElement)) {
      // Focus escaped (body / backdrop / removed control): pull it back in.
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  }

  const firstFocusable = getFocusableElements(container)[0];
  (firstFocusable ?? container).focus();

  doc.addEventListener('keydown', handleKeyDown);
  return () => {
    doc.removeEventListener('keydown', handleKeyDown);
    if (
      previouslyFocused &&
      previouslyFocused !== doc.body &&
      previouslyFocused.isConnected &&
      !container.contains(previouslyFocused)
    ) {
      previouslyFocused.focus();
    }
  };
}
