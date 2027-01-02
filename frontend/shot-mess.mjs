import { chromium } from 'playwright-core';
const routes = ['/','/pricing','/login','/signup','/forgot-password','/guides/ai-sales-agents','/blog','/dashboard','/owner','/agent'];
const browser = await chromium.launch({ executablePath: process.env.HOME+'/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome', args:['--no-sandbox'] });
for (const vp of [{name:'desktop',width:1440,height:900},{name:'mobile',width:390,height:844}]) {
  const page = await browser.newPage({ viewport: vp });
  for (const r of routes) {
    const slug = r === '/' ? 'home' : r.replace(/\//g,'-').slice(1);
    try {
      await page.goto('http://127.0.0.1:4173' + r, { waitUntil:'networkidle', timeout:20000 }).catch(()=>{});
      await page.waitForTimeout(1200);
      const m = await page.evaluate(() => ({ url: location.pathname, sw: document.documentElement.scrollWidth, iw: innerWidth, text: document.body.innerText.slice(0,140).replace(/\n/g,' | ') }));
      console.log(vp.name, r, '->', m.url, 'overflowX=', m.sw > m.iw + 1, m.sw + '/' + m.iw, '|', m.text);
      await page.screenshot({ path: `/tmp/mess-shots/${vp.name}-${slug}.png` });
    } catch (e) { console.log(vp.name, r, 'ERROR', e.message); }
  }
  await page.close();
}
await browser.close();
