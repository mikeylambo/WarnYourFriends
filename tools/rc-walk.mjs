// RC walkthrough (2026-12-01): every menu screen, a full Story run to its end, the recap, the pause menu, on desktop
// and phone landscape. Screenshots → docs/evidence/rc/<device>-NN-<name>.png; prints every console/page error.
// Usage: npm run build && node tools/rc-walk.mjs
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const OUT = 'docs/evidence/rc';
mkdirSync(OUT, { recursive: true });
const server = spawn('npx', ['vite', 'preview', '--port', '4185', '--strictPort'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 2500));
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const DEV = process.env.ONLY ? [process.env.ONLY] : ['desktop', 'phone'];
for (const dev of DEV) {
  const ctx = await browser.newContext(dev === 'desktop' ? { viewport: { width: 1280, height: 720 } } : { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
  page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errs.push(`${m.type()}: ${m.text()}`));
  page.on('response', (r) => r.status() >= 400 && errs.push(`HTTP ${r.status()}: ${r.url()}`));
  let n = 0;
  const shot = async (name, wait = 400) => {
    await page.waitForTimeout(wait);
    await page.screenshot({ path: `${OUT}/${dev}-${String(++n).padStart(2, '0')}-${name}.png` });
  };
  const press = (sel) => (dev === 'desktop' ? page.click(sel) : page.tap(sel));
  await page.goto('http://localhost:4185/?seed=11');
  await page.waitForSelector('#ui [data-screen-id="title"]', { timeout: 20000 });
  await shot('title', 1500);
  await press('[data-choice-id="start"]');
  await page.waitForSelector('#ui [data-screen-id="main-menu"]');
  await shot('main-menu', 1200);
  for (const [choice, open, back] of [['howto', '#recap .briefing', '#brief-go'], ['awards', '#recap .awards', '#aw-back'], ['credits', '#recap .credits', '#cr-back']]) {
    await press(`[data-choice-id="${choice}"]`);
    await page.waitForSelector(open, { timeout: 4000 }).catch(() => errs.push(`walk: ${choice} did not open`));
    await shot(choice, 700);
    await press(back);
    await page.waitForSelector('#ui [data-screen-id="main-menu"]', { timeout: 4000 }).catch(() => errs.push(`walk: ${choice} back failed`));
  }
  await press('[data-choice-id="settings"]');
  for (const t of ['game', 'controls', 'display', 'audio']) {
    await press(`[data-choice-id="wyf-tab-${t}"]`);
    await shot(`settings-${t}`);
  }
  await press('#ui [data-screen-id="settings"] [data-back]');
  await page.waitForSelector('#ui [data-screen-id="main-menu"]');
  await press('[data-choice-id="run"]');
  await page.waitForSelector('#recap .preshow');
  await shot('rundown', 700);
  await press('#ps-go');
  await page.waitForFunction(() => window.__GAME.started, null, { timeout: 10000 });
  await shot('live-start', 2500);
  await page.keyboard.press('Escape');
  await shot('pause', 600);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__GAME.setBot(true));
  // Step the Story at speed; a shot as each district's card comes up (stepped, then a beat of real time to draw).
  const D = await page.evaluate(() => window.__GAME.sim.track.segmentAt(window.__GAME.sim.giant.s).district ?? 0);
  let seen = D;
  for (let k = 0; k < 400; k++) {
    const r = await page.evaluate(() => { const G = window.__GAME; for (let i = 0; i < 10 && G.sim.live; i++) G.step(6); return { live: G.sim.live, d: G.sim.track.segmentAt(G.sim.giant.s).district ?? 0, t: Math.round(G.sim.time) }; });
    if (r.d !== seen) { seen = r.d; await shot(`district-${r.d}`, 900); }
    if (!r.live) { console.log(dev, 'story ended at', r.t, 's in district', r.d); break; }
  }
  await shot('ending', 1500);
  await page.waitForFunction(() => window.__GAME.replay?.().playing, null, { timeout: 8000 }).then(() => shot('replay', 2500)).catch(() => errs.push('walk: no replay'));
  await page.waitForSelector('#recap:not([hidden])', { timeout: 60000 }).catch(() => errs.push('walk: no recap'));
  await shot('recap', 2500);
  await page.evaluate(() => document.querySelector('#recap')?.scrollTo?.(0, 9999));
  await shot('recap-scrolled', 600);
  console.log(dev, 'errors/warnings:', errs.length ? '\n  ' + [...new Set(errs)].join('\n  ') : 'none');
  await ctx.close();
}
await browser.close();
server.kill();
