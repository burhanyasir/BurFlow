import { describe, expect, it } from 'vitest';
import { HtmlParser } from '../parsers/parsers';

describe('scanner sale banner', () => {
  it('announcement bar inside header survives as typed sale record', async () => {
    const html = `<html><head><title>Shop</title></head><body>
      <header><div class="announcement-bar">Christmas Sale ends 31 Dec — prices go back up after 11:59pm AEDT</div>
      <nav>Home Shop About Contact</nav></header>
      <main><h1>Dog Cooling Vest</h1><p>Price A$59.95. Wet wring wear.</p></main>
      <footer>Copyright 2026 Shop</footer></body></html>`;
    const doc: any = await new HtmlParser().parse(html, 'index.html', 'tenant1');
    expect(doc.content).toMatch(/Sale policy:/);
    expect(doc.content).toMatch(/31 Dec/);
    expect(doc.content).toMatch(/11:59pm AEDT/);
    expect(doc.content).not.toMatch(/Home Shop About Contact/);
  });
  it('stale + current banner dedupes to latest date only', async () => {
    const html = `<html><body>
      <header><div>Christmas Sale ends 22 December — prices go back up after 11:59pm AEDT</div></header>
      <aside><div>Christmas Sale ends 31 Dec — prices go back up after 11:59pm AEDT</div></aside>
      <main><h1>Dog Cooling Vest</h1><p>Price A$59.95.</p></main></body></html>`;
    const doc: any = await new HtmlParser().parse(html, 'index.html', 'tenant1');
    expect(doc.content).toMatch(/Sale policy:.*31 Dec/);
    expect(doc.content).not.toMatch(/22 December/);
    expect((doc.content.match(/Sale policy:/g) || []).length).toBe(1);
  });
  it('no banner, no invented sale record', async () => {
    const html = `<html><body><header><nav>Home Shop</nav></header><main><h1>Trail Jacket</h1><p>USD 80</p></main></body></html>`;
    const doc: any = await new HtmlParser().parse(html, 'index.html', 'tenant1');
    expect(doc.content).not.toMatch(/Sale policy:/);
  });
});
