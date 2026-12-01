/**
 * Story soak (2026-12-01, RC): the shipping rules (enableProto, as the browser runs), N full Story runs, bot-driven
 * with a careless lane change now and then (the bot alone dodges too well to find contact bugs).
 *
 *   - Law 1: speed never below the floor; no NaN; never stalls (3s of travel ≥ 75% of the floor's)
 *   - he never ends a tick inside a vehicle he can't smash (outside Rampage), police included
 *   - vehicles overlap each other in under 0.05% of sampled frames (moving ones; parked pairs don't move)
 *   - every Story run ends (signs off, busted, or loses the audience) before 600s
 *
 * Usage: tsx tools/soak-story.ts [seeds=30]
 */
import { TUNING, enableProto } from '../src/tuning';
import { Sim } from '../src/sim/sim';
import { Bot } from '../src/sim/bot';

enableProto();
const seeds = Number(process.argv[2] ?? 30);
const VEH = new Set(['car', 'van', 'newsvan', 'foodtruck', 'compact', 'cruiser', 'suv', 'truck', 'bus', 'armored', 'carrier', 'dozer']);
const failures: string[] = [];
const fail = (m: string) => failures.length < 30 && failures.push(m);
let frames = 0, overlapFrames = 0, inside = 0, ended = 0, signed = 0;
const t0 = Date.now();
for (let seed = 7000; seed < 7000 + seeds; seed++) {
  const sim = new Sim({ seed, growth: true });
  const bot = new Bot(sim);
  const hist: number[] = [];
  let i = 0;
  for (; i < 60 * 600 && sim.live; i++) {
    const inp = bot.input();
    if (i % 240 === 0) inp.lane = ((i * 7919 + seed) % 3) - 1;
    sim.step(inp);
    const g = sim.giant;
    if (!Number.isFinite(g.s) || !Number.isFinite(g.d) || !Number.isFinite(g.speed)) { fail(`seed ${seed}: NaN at ${sim.time.toFixed(2)}s`); break; }
    if (g.speed < TUNING.giant.speedFloor - 1e-6) fail(`seed ${seed}: speed ${g.speed.toFixed(2)} under the floor at ${sim.time.toFixed(2)}s`);
    hist.push(g.s);
    if (hist.length > 180) {
      const made = g.s - hist.shift()!;
      if (made < 3 * TUNING.giant.speedFloor * 0.75) fail(`seed ${seed}: stalled (${made.toFixed(2)}m in 3s) at ${sim.time.toFixed(2)}s`);
    }
    // He never ends a tick inside something he can't smash.
    if (g.air <= 0 && !sim.inRampage) {
      const r = sim.radius();
      const near = [...sim.track.propsBetween(g.s - r - 8, g.s + r + 8).filter((p) => VEH.has(p.kind) && p.cls !== 'immovable'), ...sim.pursuit.solidBetween(g.s - r - 8, g.s + r + 8)];
      for (const p of near) {
        if (!p.alive) continue;
        const ds = g.s - Math.max(p.s - p.hl, Math.min(g.s, p.s + p.hl)), dd = g.d - Math.max(p.d - p.hw, Math.min(g.d, p.d + p.hw));
        if (ds * ds + dd * dd < (r * 0.6) ** 2) {
          inside++;
          fail(`seed ${seed}: inside a ${(p as { unit?: string }).unit ?? p.kind} at ${sim.time.toFixed(2)}s`);
        }
      }
    }
    if (i % 6) continue;
    frames++;
    type Box = { s: number; d: number; hl: number; hw: number; moving: boolean };
    const boxes: Box[] = [];
    for (const p of sim.track.propsBetween(g.s - 40, g.s + 120)) if (p.alive && VEH.has(p.kind)) boxes.push({ s: p.s, d: p.d, hl: p.hl, hw: p.hw, moving: !!p.mover?.active });
    for (const u of sim.pursuit.units) if (u.alive && u.unit !== 'chopper' && u.unit !== 'spike' && Math.abs(u.s - g.s) < 120) boxes.push({ s: u.s, d: u.d, hl: u.hl, hw: u.hw, moving: true });
    for (const c of sim.escort.cruisers) if (c.active) boxes.push({ s: c.s, d: c.d, hl: TUNING.escort.hl, hw: TUNING.escort.hw, moving: true });
    let any = false;
    for (let a = 0; a < boxes.length && !any; a++)
      for (let b = a + 1; b < boxes.length; b++) {
        const A = boxes[a], B = boxes[b];
        if ((A.moving || B.moving) && Math.abs(A.s - B.s) < (A.hl + B.hl) * 0.85 && Math.abs(A.d - B.d) < (A.hw + B.hw) * 0.85) { any = true; break; }
      }
    if (any) overlapFrames++;
  }
  if (sim.live) fail(`seed ${seed}: still live after ${(i / 60).toFixed(0)}s`);
  else ended++;
  if (sim.show.state === 'cleared') signed++;
}
const pct = (overlapFrames / Math.max(1, frames)) * 100;
if (pct >= 0.05) fail(`vehicles overlap in ${pct.toFixed(3)}% of sampled frames (limit 0.05%)`);
console.log(`story soak: ${seeds} runs in ${((Date.now() - t0) / 1000).toFixed(0)}s; ended ${ended}, signed off ${signed}; inside a vehicle ${inside} ticks; vehicle overlap ${pct.toFixed(3)}% of ${frames} frames`);
if (failures.length) {
  console.error('STORY SOAK FAIL\n  ' + failures.join('\n  '));
  process.exit(1);
}
console.log('story soak OK');
