// Endless evidence (2026-11-30): the timed producer's ask on the panel with its clock, an ask landing, phone landscape too.
// Usage: npm run build && node tools/shots-endless.mjs  (writes docs/evidence/endless/*.png)
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const OUT = 'docs/evidence/endless';
mkdirSync(OUT, { recursive: true });
const server = spawn('npx', ['vite', 'preview', '--port', '4181', '--strictPort'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 2500));
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
for (const [tag, vp] of [['desktop', { width: 1280, height: 720 }], ['phone', { width: 844, height: 390 }]]) {
  const page = await browser.newPage({ viewport: vp, deviceScaleFactor: 2 });
  await page.goto('http://localhost:4181/?seed=5002&step=1&autostart=1&mode=endless&cuts=0&debug=0&time=night');
  await page.waitForFunction(() => window.__GAME?.started, null, { timeout: 30000 });
  await page.evaluate(() => window.__GAME.setBot(true));
  const shot = async (cond, file, after = 0) => {
    const r = await page.evaluate(([c, after]) => {
      const G = window.__GAME;
      const f = new Function('G', 'fresh', `return ${c}`);
      for (let i = 0; i < 60 * 200 && G.sim.live; i++) {
        const n = G.events.length;
        G.step(1);
        if (f(G, G.events.slice(n))) {
          G.step(after);
          const a = G.sim.asks.list[G.sim.asks.list.length - 1];
          return { t: Math.round(G.sim.time), ask: a && { text: a.text, progress: a.progress, n: a.n, done: a.done, failed: a.failed } };
        }
      }
      return null;
    }, [cond, after]);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${OUT}/${tag}-${file}.png` });
    console.log(tag, file, JSON.stringify(r));
  };
  await shot('!!G.sim.asks.active && G.sim.asks.active.deadline - G.sim.time < G.sim.asks.active.window - 3', 'ask-live');
  await shot('G.sim.asks.list.some((a, i) => a.done && i === G.sim.asks.list.length - 1)', 'ask-landed', 20);
  await page.close();
}
await browser.close();
server.kill();
