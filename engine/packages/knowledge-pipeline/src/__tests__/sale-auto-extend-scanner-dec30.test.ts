import { describe, expect, it } from 'vitest';
import { HtmlParser } from '../parsers/parsers';

// Burhan order 2026-12-30: weekly auto-extend must survive the
// scanner as a structured record, clause before or after timezone.
describe('scanner sale auto-extend banner', () => {
  it('clause before timezone: structured weekly line emitted', async () => {
    const html = `<html><body>
      <header><div>Summer Sale current period ends 7 Jan 2027, extended week to week while it remains on — 11:59pm AEDT</div>
      <nav>Home Shop</nav></header>
      <main><h1>Dog Cooling Vest</h1><p>Price A$59.95.</p></main></body></html>`;
    const doc: any = await new HtmlParser().parse(html, 'index.html', 'tenant1');
    expect(doc.content).toMatch(/Sale policy:.*7 Jan 2027/);
    expect(doc.content).toMatch(/Sale ends at: 2027-01-07T23:59:00\+11:00/);
    expect(doc.content).toMatch(/Sale auto-extends: weekly/);
  });
  it('clause after timezone is preserved, not truncated away', async () => {
    const html = `<html><body>
      <header><div>Summer Sale ends 7 Jan 2027 — 11:59pm AEDT, extended week to week</div></header>
      <main><h1>Dog Cooling Vest</h1><p>Price A$59.95.</p></main></body></html>`;
    const doc: any = await new HtmlParser().parse(html, 'index.html', 'tenant1');
    expect(doc.content).toMatch(/Sale auto-extends: weekly/);
    expect(doc.content).toMatch(/week to week/);
  });
  it('fixed banner emits no auto-extend line', async () => {
    const html = `<html><body>
      <header><div>Christmas Sale ends 31 Dec 2026 — 11:59pm AEDT</div></header>
      <main><h1>Dog Cooling Vest</h1><p>Price A$59.95.</p></main></body></html>`;
    const doc: any = await new HtmlParser().parse(html, 'index.html', 'tenant1');
    expect(doc.content).toMatch(/Sale policy:.*31 Dec/);
    expect(doc.content).not.toMatch(/auto-extends/);
  });
  it('negated extension never opts in', async () => {
    const html = `<html><body>
      <header><div>Summer Sale ends 7 Jan 2027 — 11:59pm AEDT, will not be extended week to week</div></header>
      <main><h1>Dog Cooling Vest</h1><p>Price A$59.95.</p></main></body></html>`;
    const doc: any = await new HtmlParser().parse(html, 'index.html', 'tenant1');
    expect(doc.content).not.toMatch(/Sale auto-extends: weekly/);
  });
});
