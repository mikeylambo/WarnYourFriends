// Controller and touch parity (2026-12-01, RC pass): the whole loop with only a gamepad (a stubbed navigator.getGamepads),
// then only touch: title → Story → Tonight's Rundown → live → pause → resume → the run ends → recap → back to the menu;
// and Daily with the pad. Prints where a step gets stuck. Usage: npm run build && node tools/pad-loop.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const server = spawn('npx', ['vite', 'preview', '--port', '4191', '--strictPort'], { stdio: 'ignore', detached: true });
await new Promise((r) => setTimeout(r, 2500));
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let bad = 0;
const ok = (m) => console.log('  ok', m);
const fail = (m) => { console.log('  FAIL', m); bad++; };
const where = (p) => p.evaluate(() => ({ screen: document.querySelector('#ui [data-screen-id]:not([hidden])')?.dataset.screenId ?? null, card: !document.getElementById('recap').hidden ? (document.querySelector('#recap .card, #recap .rc')?.className ?? 'recap') : null, started: !!window.__GAME?.started, paused: !!window.__GAME?.paused, live: !!window.__GAME?.sim?.live }));

// --- Gamepad: a fake pad whose buttons the test holds and releases. ---
const STUB = () => {
  const btn = () => ({ pressed: false, touched: false, value: 0 });
  const pad = { id: 'Xbox Wireless Controller (STANDARD GAMEPAD)', index: 0, connected: true, mapping: 'standard', timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, btn) };
  window.__pad = pad;
  navigator.getGamepads = () => [pad, null, null, null];
  window.dispatchEvent(Object.assign(new Event('gamepadconnected'), { gamepad: pad }));
};
async function tap(p, b) {
  await p.evaluate((b) => { window.__pad.buttons[b] = { pressed: true, touched: true, value: 1 }; window.__pad.timestamp++; }, b);
  await p.waitForTimeout(160);
  await p.evaluate((b) => { window.__pad.buttons[b] = { pressed: false, touched: false, value: 0 }; window.__pad.timestamp++; }, b);
  await p.waitForTimeout(450);
}
const A = 0, B = 1, START = 9, DOWN = 13;
async function padLoop(mode) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  await p.addInitScript(STUB);
  await p.goto('http://localhost:4191/?seed=21');
  await p.waitForSelector('#ui [data-screen-id="title"]', { timeout: 20000 });
  await p.waitForTimeout(800);
  await tap(p, A);
  let w = await where(p);
  if (w.screen !== 'main-menu') fail(`pad ${mode}: A on the title → ${JSON.stringify(w)}`); else ok(`pad ${mode}: A on the title opens the main menu`);
  if (mode === 'daily') { await tap(p, DOWN); await tap(p, DOWN); }
  await tap(p, A);
  w = await where(p);
  if (mode === 'story') {
    if (!w.card?.includes('preshow')) fail(`pad story: A on Story → ${JSON.stringify(w)}`);
    else {
      ok('pad story: A on Story opens Tonight\'s Rundown');
      // Go live with the pad: the Rundown's GO LIVE must be reachable.
      await tap(p, START); // some cards treat Start as go
      w = await where(p);
      if (!w.started) { await tap(p, A); w = await where(p); }
      if (!w.started) fail(`pad story: can't go live from the Rundown with the pad (${JSON.stringify(w)}; focused: ${await p.evaluate(() => document.activeElement?.id || document.activeElement?.className)})`);
      else ok('pad story: goes live from the Rundown');
    }
  } else {
    await p.waitForTimeout(800);
    w = await where(p);
    if (!w.started) { await tap(p, A); w = await where(p); }
    if (!w.started) fail(`pad daily: Daily did not start (${JSON.stringify(w)})`); else ok('pad daily: Daily goes live');
  }
  if (!w.started) { console.log(errs); await ctx.close(); return; }
  await p.waitForFunction(() => window.__GAME.state().time > 1, null, { timeout: 15000 }).catch(() => {});
  // First-broadcast How to Play / tips may be up: A clears them.
  const lane0 = await p.evaluate(() => window.__GAME.sim.giant.lane);
  await tap(p, 15);
  await p.waitForTimeout(600);
  const lane1 = await p.evaluate(() => window.__GAME.sim.giant.lane);
  if (lane1 !== lane0) ok(`pad ${mode}: d-pad right changes lane (${lane0} → ${lane1})`); else fail(`pad ${mode}: d-pad right did nothing`);
  await tap(p, START);
  w = await where(p);
  if (!w.paused || w.screen !== 'pause') fail(`pad ${mode}: Start did not pause (${JSON.stringify(w)})`); else ok(`pad ${mode}: Start pauses`);
  await tap(p, B);
  w = await where(p);
  if (w.paused) fail(`pad ${mode}: B did not resume (${JSON.stringify(w)})`); else ok(`pad ${mode}: B resumes`);
  // End the run (lose the audience), then wait for the recap through the replay (A skips it).
  await p.evaluate(() => { const G = window.__GAME; for (let i = 0; i < 300 && G.sim.live; i++) { G.step(30); G.sim.show.ratings = 0; } });
  await p.waitForTimeout(2500);
  for (let i = 0; i < 6; i++) {
    w = await where(p);
    if (w.card && /rc|recap/.test(w.card) && !w.card.includes('unlock')) break;
    await tap(p, A); // skip the replay / dismiss an unlock
    await p.waitForTimeout(800);
  }
  w = await where(p);
  if (!w.card) fail(`pad ${mode}: no recap (${JSON.stringify(w)})`); else ok(`pad ${mode}: recap up (${w.card})`);
  const focus = await p.evaluate(() => document.activeElement?.textContent?.trim().slice(0, 20) ?? '');
  // B on the recap: back to the menu.
  await tap(p, B);
  await p.waitForTimeout(800);
  w = await where(p);
  if (w.screen === 'main-menu') ok(`pad ${mode}: B on the recap returns to the main menu (focus was "${focus}")`);
  else {
    // Or move to MENU and press A.
    await tap(p, 15); await tap(p, A); await p.waitForTimeout(800); w = await where(p);
    if (w.screen === 'main-menu') ok(`pad ${mode}: recap → right, A on MENU returns to the main menu`); else fail(`pad ${mode}: can't leave the recap with the pad (${JSON.stringify(w)}, focus "${focus}")`);
  }
  if (errs.length) fail(`pad ${mode}: page errors ${errs.join(' | ')}`);
  await ctx.close();
}

// --- Touch only: taps and swipes, phone landscape. ---
async function touchLoop() {
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto('http://localhost:4191/?seed=22');
  await p.waitForSelector('[data-choice-id="start"]', { timeout: 20000 });
  await p.tap('[data-choice-id="start"]');
  await p.waitForSelector('[data-choice-id="run"]');
  await p.tap('[data-choice-id="run"]');
  await p.waitForSelector('#ps-go', { timeout: 4000 }).catch(() => {});
  await p.waitForTimeout(400);
  await p.tap('#ps-go');
  await p.waitForFunction(() => window.__GAME.started && window.__GAME.state().time > 1, null, { timeout: 15000 }).catch(() => {});
  let w = await where(p);
  if (!w.started) { fail(`touch: did not go live (${JSON.stringify(w)})`); await ctx.close(); return; }
  ok('touch: title → Story → Rundown → live');
  // Swipe right.
  const lane0 = await p.evaluate(() => window.__GAME.sim.giant.lane);
  // Swipe toward open road (lane 0 is the rightmost). Fired from inside the page in one go: through CDP each step
  // took ~0.4s on software GL, past the game's 0.35s swipe window.
  const dir = lane0 === 0 ? -1 : 1;
  await p.evaluate((dir) => {
    const el = document.getElementById('view');
    const T = (x) => new Touch({ identifier: 1, target: el, clientX: x, clientY: 250 });
    const fire = (type, x) => el.dispatchEvent(new TouchEvent(type, { cancelable: true, bubbles: true, touches: type === 'touchend' ? [] : [T(x)], changedTouches: [T(x)] }));
    fire('touchstart', 400); fire('touchmove', 400 + dir * 60); fire('touchmove', 400 + dir * 140); fire('touchend', 400 + dir * 140);
  }, dir);
  await p.waitForTimeout(700);
  const lane1 = await p.evaluate(() => window.__GAME.sim.giant.lane);
  if (lane1 !== lane0) ok(`touch: swipe ${dir > 0 ? 'right' : 'left'} changes lane (${lane0} → ${lane1})`); else fail('touch: swipe did nothing');
  // The on-screen pause button.
  const pb = await p.evaluate(() => { const b = [...document.querySelectorAll('button, [role=button]')].find((e) => /pause/i.test(e.getAttribute('aria-label') ?? e.id ?? '') && e.checkVisibility()); return b ? '#' + b.id : null; });
  if (!pb) fail('touch: no visible pause button');
  else {
    await p.tap(pb);
    await p.waitForTimeout(500);
    w = await where(p);
    if (!w.paused) fail('touch: pause button did not pause'); else ok(`touch: pause button (${pb}) pauses`);
    await p.tap('[data-choice-id="resume"]');
    await p.waitForTimeout(500);
    w = await where(p);
    if (w.paused) fail('touch: Resume did not resume'); else ok('touch: Resume resumes');
  }
  await p.evaluate(() => { const G = window.__GAME; for (let i = 0; i < 300 && G.sim.live; i++) { G.step(30); G.sim.show.ratings = 0; } });
  await p.waitForTimeout(2500);
  for (let i = 0; i < 6; i++) {
    w = await where(p);
    if (w.card && /rc|recap/.test(w.card) && !w.card.includes('unlock')) break;
    await p.touchscreen.tap(422, 195); // tap skips the replay / an unlock
    await p.waitForTimeout(900);
  }
  w = await where(p);
  if (!w.card) fail(`touch: no recap (${JSON.stringify(w)})`); else ok(`touch: recap up (${w.card})`);
  const menuBtn = await p.evaluate(() => { const b = [...document.querySelectorAll('#recap button')].find((e) => /^menu$/i.test(e.textContent.trim())); return b ? (b.id ? '#' + b.id : null) : null; });
  if (!menuBtn) fail('touch: no MENU button on the recap');
  else {
    await p.tap(menuBtn);
    await p.waitForTimeout(900);
    w = await where(p);
    if (w.screen === 'main-menu') ok('touch: MENU on the recap returns to the main menu'); else fail(`touch: MENU → ${JSON.stringify(w)}`);
  }
  if (errs.length) fail(`touch: page errors ${errs.join(' | ')}`);
  await ctx.close();
}

await padLoop('story');
await padLoop('daily');
await touchLoop();
await browser.close();
try { process.kill(-server.pid); } catch {}
console.log(bad ? `${bad} problem(s)` : 'pad + touch loops OK');
process.exit(bad ? 1 : 0);
