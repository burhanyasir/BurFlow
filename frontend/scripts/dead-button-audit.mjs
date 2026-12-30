#!/usr/bin/env node
/**
 * Dead-button audit (dashqa-dec30, extended dash-customer-dec30):
 * every <button>/<Button>/<DashButton> in frontend/src must carry
 * onClick/onPress, type="submit", a spread, a disabled state, or
 * sit directly inside a <Link>/<a> — DashButton is the dashboard's
 * main button and was invisible to this audit (142 usages); every <a>
 * must carry href/onClick/spread and never href="#"/"". Comments
 * mentioning <button> are stripped first. The dev design-system
 * showcase page is excluded by name (inert specimens, noIndex).
 * Usage: node frontend/scripts/dead-button-audit.mjs [dir]
 * Exit 1 with one line per hit when a dead control is found.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = process.argv[2]
  || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.tsx$/.test(e.name) && !p.includes(`${path.sep}dev${path.sep}`)) files.push(p);
  }
})(root);

function tagEnd(src, i) {
  let depth = 0; let q = null;
  for (let j = i; j < src.length; j += 1) {
    const c = src[j];
    if (q) { if (c === q && src[j - 1] !== '\\') q = null; continue; }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if (c === '{') depth += 1;
    else if (c === '}') depth -= 1;
    else if (c === '>' && depth === 0) return j;
  }
  return -1;
}

let total = 0;
const hits = [];
for (const f of files) {
  const raw = fs.readFileSync(f, 'utf8');
  // Blank block comments (keep newlines for line numbers).
  const src = raw.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const inLineComment = (idx) => {
    const lineStart = src.lastIndexOf('\n', idx) + 1;
    return src.slice(lineStart, idx).includes('//');
  };
  for (const m of src.matchAll(/<(button|Button|DashButton)\b/g)) {
    if (inLineComment(m.index)) continue;
    total += 1;
    const attrs = src.slice(m.index, tagEnd(src, m.index));
    const line = src.slice(0, m.index).split('\n').length;
    const ok = /onClick|onPress|type=["']submit["']|\{\.\.\.|disabled/.test(attrs);
    const before = src.slice(Math.max(0, m.index - 220), m.index);
    const wrapped = /<Link[^>]*>\s*$/.test(before) || /<a\b[^>]*>\s*$/.test(before);
    if (!ok && !wrapped) hits.push(`${f}:${line} <${m[1]}> no handler ${attrs.replace(/\s+/g, ' ').slice(0, 140)}`);
    if (/onClick=\{\(\)\s*=>\s*\{\s*\}\}|onClick=\{\(\)\s*=>\s*console\./.test(attrs)) {
      hits.push(`${f}:${line} empty/console-only onClick`);
    }
  }
  for (const m of src.matchAll(/<a\b/g)) {
    if (inLineComment(m.index)) continue;
    const attrs = src.slice(m.index, tagEnd(src, m.index));
    if (attrs.startsWith('<a[^')) continue; // regex literal, not JSX
    const line = src.slice(0, m.index).split('\n').length;
    if (!/href=|onClick|\{\.\.\./.test(attrs)) hits.push(`${f}:${line} <a> no href/onClick`);
    if (/href=["']#["']|href=["']["']/.test(attrs)) hits.push(`${f}:${line} <a href="#"/empty>`);
  }
}
console.log(`dead-button-audit: files=${files.length} buttons=${total} hits=${hits.length}`);
for (const h of hits) console.log(h);
process.exit(hits.length ? 1 : 0);
