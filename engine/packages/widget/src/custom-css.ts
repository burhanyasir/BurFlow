/**
 * Tenant custom CSS safety for the widget bundle (defense in depth: the
 * API validates on write and drops unsafe legacy values on read, but the
 * widget can also be configured directly by an embedder/agency).
 *
 * Custom CSS is injected into the host page <head> unscoped, so:
 *  1. external-resource vectors (url(), @import, @font-face,
 *     image-set()/cross-fade()/image(), legacy script vectors) are
 *     rejected on the CSS-escape-decoded, comment-stripped form —
 *     `\75 rl(...)` IS url(...) to the browser, plain-text matching
 *     misses it;
 *  2. every selector must start from a widget-scoped compound
 *     (.cw-, #cw-, .burflow-, [data-cw-]); sibling combinators and
 *     :has() escape the widget subtree, `:root` may only set
 *     --cw- / --burflow- properties.
 * Unsafe CSS is dropped whole, never regex-stripped.
 * KEEP IN SYNC with saas-api src/utils/branding-validation.ts.
 */

const CSS_DANGER_RE = /(url\s*\(|@import\b|@font-face\b|@namespace\b|image-set\s*\(|cross-fade\s*\(|image\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:|behavior\s*:|-moz-binding\s*:)/i;

/** Decode CSS escapes and strip comments (outside strings) for checking. */
export function normalizeCssForCheck(css: string): string {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const ch = css[i];
    if (ch === '"' || ch === "'") {
      // Copy string verbatim (escapes inside a string cannot form a
      // function/at-rule token).
      let j = i + 1;
      while (j < css.length && css[j] !== ch) {
        if (css[j] === '\\') j++;
        j++;
      }
      out += css.slice(i, Math.min(j + 1, css.length));
      i = j + 1;
      continue;
    }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end === -1 ? css.length : end + 2;
      continue;
    }
    if (ch === '\\') {
      const rest = css.slice(i + 1);
      const hex = /^[0-9a-fA-F]{1,6}/.exec(rest);
      if (hex) {
        let consumed = 1 + hex[0].length;
        // One whitespace terminator after a hex escape is consumed.
        if (css[i + consumed] === '\r' && css[i + consumed + 1] === '\n') consumed += 2;
        else if (/[ \t\n\f\r]/.test(css[i + consumed] || '')) consumed += 1;
        const cp = parseInt(hex[0], 16);
        out += cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)
          ? '�' : String.fromCodePoint(cp);
        i += consumed;
        continue;
      }
      const next = css[i + 1];
      if (next === undefined) { i++; continue; }
      if (next === '\n' || next === '\f') { i += 2; continue; }
      if (next === '\r') { i += css[i + 2] === '\n' ? 3 : 2; continue; }
      out += next;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Split on a top-level separator (paren/bracket/string aware). */
function splitTopLevel(text: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      i++;
      while (i < text.length && text[i] !== ch) { if (text[i] === '\\') i++; i++; }
      continue;
    }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === sep && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

const WIDGET_SCOPED_RE = /[.#](?:cw|burflow)-[\w-]|\[data-(?:cw|burflow)-/i;

/** Sibling combinators at top level escape the widget subtree. */
function hasTopLevelSibling(sel: string): boolean {
  let depth = 0;
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (ch === '"' || ch === "'") {
      i++;
      while (i < sel.length && sel[i] !== ch) { if (sel[i] === '\\') i++; i++; }
      continue;
    }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && (ch === '+' || ch === '~')) return true;
  }
  return false;
}

function selectorError(selector: string, body: string): string | null {
  const sel = selector.trim();
  if (!sel) return 'empty selector';
  if (/:has\s*\(/i.test(sel)) return ':has() can target host ancestors';
  if (hasTopLevelSibling(sel)) {
    return 'sibling combinators can target host elements';
  }
  // Compounds split on top-level combinators (descendant/child;
  // sibling combinators were rejected above).
  const compounds: string[] = [];
  {
    let d = 0;
    let start = 0;
    for (let i = 0; i < sel.length; i++) {
      const ch = sel[i];
      if (ch === '"' || ch === "'") {
        i++;
        while (i < sel.length && sel[i] !== ch) { if (sel[i] === '\\') i++; i++; }
        continue;
      }
      if (ch === '(' || ch === '[') d++;
      else if (ch === ')' || ch === ']') d--;
      else if (d === 0 && (ch === '>' || /\s/.test(ch))) {
        const part = sel.slice(start, i).trim();
        if (part) compounds.push(part);
        start = i + 1;
      }
    }
    const part = sel.slice(start).trim();
    if (part) compounds.push(part);
  }
  const first = compounds[0] || '';
  // security122: data-cw-theme is stamped on the HOST page's <html>
  // element, so a [data-cw-theme] compound is a root selector, not
  // widget scope — `[data-cw-theme] body{...}` redressed the whole
  // host page while passing as scoped. It may only appear as the
  // theme ancestor of a widget-scoped compound (the widget's own
  // `html[data-cw-theme='dark'] .cw-container` shape), or alone as a
  // root rule setting only --cw- / --burflow- properties.
  if (/\[\s*data-cw-theme\b/i.test(first)) {
    if (compounds.length === 1) {
      for (const decl of splitTopLevel(body, ';')) {
        const prop = decl.split(':')[0]?.trim() || '';
        if (prop && !/^--(?:cw|burflow)-/i.test(prop)) {
          return ':root rules may only set --cw- / --burflow- properties';
        }
      }
      return null;
    }
    const second = compounds[1];
    const scopedAt = second.search(/[.#](?:cw|burflow)-[\w-]/i);
    const functionalAt = second.search(/:(?:not|is|where|matches)\s*\(/i);
    if (scopedAt === -1 || (functionalAt !== -1 && functionalAt < scopedAt)) {
      return `selector "${sel.slice(0, 60)}" is not widget-scoped (.cw-, #cw-, .burflow-)`;
    }
    return null;
  }
  if (/^(:root|html)$/i.test(first)) {
    // Only widget custom properties may be set on the host root.
    for (const decl of splitTopLevel(body, ';')) {
      const prop = decl.split(':')[0]?.trim() || '';
      if (prop && !/^--(?:cw|burflow)-/i.test(prop)) {
        return ':root rules may only set --cw- / --burflow- properties';
      }
    }
    return null;
  }
  const scopedAt = first.search(WIDGET_SCOPED_RE);
  if (scopedAt === -1) return `selector "${sel.slice(0, 60)}" is not widget-scoped (.cw-, #cw-, .burflow-)`;
  // `*:not(.cw-x)` contains a scoped class but targets the whole host;
  // the scoped component must come before any :not/:is/:where.
  const functionalAt = first.search(/:(?:not|is|where|matches)\s*\(/i);
  if (functionalAt !== -1 && functionalAt < scopedAt) {
    return `selector "${sel.slice(0, 60)}" is not widget-scoped (.cw-, #cw-, .burflow-)`;
  }
  return null;
}

function rulesError(css: string, depth: number): string | null {
  if (depth > 4) return 'CSS nesting too deep';
  let i = 0;
  while (i < css.length) {
    while (i < css.length && /[\s;]/.test(css[i])) i++;
    if (i >= css.length) break;
    // Read prelude up to top-level { or ;
    let j = i;
    let paren = 0;
    while (j < css.length) {
      const ch = css[j];
      if (ch === '"' || ch === "'") {
        j++;
        while (j < css.length && css[j] !== ch) { if (css[j] === '\\') j++; j++; }
      } else if (ch === '(' || ch === '[') paren++;
      else if (ch === ')' || ch === ']') paren--;
      else if (paren === 0 && (ch === '{' || ch === ';')) break;
      j++;
    }
    const prelude = css.slice(i, j).trim();
    if (j >= css.length) return prelude ? 'unterminated CSS rule' : null;
    if (css[j] === ';') {
      // Statement at-rules (@import/@charset/...) are never needed here.
      if (prelude) return `statement "${prelude.slice(0, 60)}" is not allowed`;
      i = j + 1;
      continue;
    }
    // Find matching close brace.
    let k = j + 1;
    let brace = 1;
    while (k < css.length && brace > 0) {
      const ch = css[k];
      if (ch === '"' || ch === "'") {
        k++;
        while (k < css.length && css[k] !== ch) { if (css[k] === '\\') k++; k++; }
      } else if (ch === '{') brace++;
      else if (ch === '}') brace--;
      k++;
    }
    if (brace !== 0) return 'unbalanced CSS braces';
    const body = css.slice(j + 1, k - 1);
    i = k;

    if (prelude.startsWith('@')) {
      const m = /^@([\w-]+)\s*([\s\S]*)$/.exec(prelude);
      const name = (m?.[1] || '').toLowerCase();
      const arg = (m?.[2] || '').trim();
      if (name === 'media' || name === 'supports' || name === 'layer' || name === 'container') {
        const err = rulesError(body, depth + 1);
        if (err) return err;
      } else if (name === 'keyframes' || name === '-webkit-keyframes') {
        // Animation names share the host namespace; require a widget
        // prefix so a tenant rule cannot redefine host animations.
        if (!/^(?:cw|burflow)-[\w-]+$/i.test(arg)) {
          return `@keyframes name "${arg.slice(0, 60)}" must start with cw- or burflow-`;
        }
        for (const part of splitTopLevel(body, '}')) {
          const inner = part.split('{')[0]?.trim() || '';
          if (inner && !/^(from|to|\d+(\.\d+)?%)(\s*,\s*(from|to|\d+(\.\d+)?%))*$/i.test(inner)) {
            return 'invalid @keyframes selector';
          }
        }
      } else {
        return `@${name} is not allowed in custom CSS`;
      }
      continue;
    }
    for (const selector of splitTopLevel(prelude, ',')) {
      const err = selectorError(selector, body);
      if (err) return err;
    }
    // Nested rules (CSS nesting) inside a declaration block must be
    // scoped too; plain declarations contain no top-level braces.
    if (body.includes('{')) {
      // Re-check any nested rule preludes conservatively: a nested
      // selector starting from & stays inside the scoped parent.
      const err = nestedRulesError(body, depth + 1);
      if (err) return err;
    }
  }
  return null;
}

function nestedRulesError(body: string, depth: number): string | null {
  // Extract nested rule blocks: text before each top-level { that is not
  // part of a declaration. Declarations end with ; — anything after the
  // last ; before a { is a nested prelude.
  let i = 0;
  while (i < body.length) {
    const open = body.indexOf('{', i);
    if (open === -1) return null;
    const before = body.slice(i, open);
    const prelude = before.slice(before.lastIndexOf(';') + 1).trim();
    let k = open + 1;
    let brace = 1;
    while (k < body.length && brace > 0) {
      if (body[k] === '{') brace++;
      else if (body[k] === '}') brace--;
      k++;
    }
    if (brace !== 0) return 'unbalanced CSS braces';
    const innerBody = body.slice(open + 1, k - 1);
    if (prelude.startsWith('@')) {
      const err = rulesError(`${prelude} { ${innerBody} }`, depth);
      if (err) return err;
    } else if (prelude) {
      for (const selector of splitTopLevel(prelude, ',')) {
        const sel = selector.trim();
        if (sel.startsWith('&')) {
          if (/:has\s*\(/i.test(sel)) return ':has() can target host ancestors';
          // security123: `&` is the scoped parent, but `& ~ *` /
          // `& + *` target host elements beside the widget — the
          // same escape the top-level sibling ban stops.
          if (hasTopLevelSibling(sel)) {
            return 'sibling combinators can target host elements';
          }
          continue;
        }
        const err = selectorError(selector, innerBody);
        if (err) return err;
      }
      // security123: deeper nesting was never checked, so
      // `.cw-x{ .cw-y{ & ~ *{...} } }` passed whole.
      if (innerBody.includes('{')) {
        if (depth > 8) return 'CSS nesting too deep';
        const err = nestedRulesError(innerBody, depth + 1);
        if (err) return err;
      }
    }
    i = k;
  }
  return null;
}

export function isSafeCustomCss(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  const normalized = normalizeCssForCheck(value);
  if (CSS_DANGER_RE.test(normalized)) return false;
  return rulesError(normalized, 0) === null;
}
