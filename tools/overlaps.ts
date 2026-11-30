// Vehicle overlap census: every step of N Story runs (bot), every pair of vehicles whose footprints overlap
// (moving traffic, parked cars, police units, the escort). Prints the worst pairs by kind so fixes can target them.
// Usage: npx tsx tools/overlaps.ts [N]   (default 20)
import { TUNING, enableProto } from '../src/tuning';
import { Sim } from '../src/sim/sim';
import { Bot } from '../src/sim/bot';

enableProto();
const N = Number(process.argv[2] ?? 20);
const VEH = new Set(['car', 'van', 'newsvan', 'foodtruck', 'compact', 'cruiser', 'suv', 'truck', 'bus', 'armored', 'carrier']);
type Box = { tag: string; s: number; d: number; hl: number; hw: number; moving: boolean };
const pairs = new Map<string, number>();
let frames = 0, bad = 0;
for (let seed = 3000; seed < 3000 + N; seed++) {
  const sim = new Sim({ seed, growth: true, ...(process.env.ENDLESS ? { endless: true } : {}) });
  const bot = new Bot(sim);
  for (let i = 0; i < 60 * 420 && sim.live; i++) {
    const inp = bot.input();
    // SLOPPY=1: a careless player, a random lane change now and then on top of the bot (hits things).
    if (process.env.SLOPPY && i % 40 === 0) inp.lane = ((i * 7919 + seed) % 3) - 1;
    sim.step(inp);
    if (i % 6) continue;
    frames++;
    const g = sim.giant;
    // The giant inside a vehicle he can't smash, outside Rampage (it reads as running through it).
    if (g.air <= 0 && !sim.inRampage) {
      const r = sim.radius();
      const solid = [...sim.track.propsBetween(g.s - r - 6, g.s + r + 6).filter((p) => p.alive && VEH.has(p.kind)), ...sim.pursuit.solidBetween(g.s - r - 6, g.s + r + 6)];
      for (const p of solid) {
        const ds = g.s - Math.max(p.s - p.hl, Math.min(g.s, p.s + p.hl)), dd = g.d - Math.max(p.d - p.hw, Math.min(g.d, p.d + p.hw));
        if (ds * ds + dd * dd < (r * 0.6) ** 2) {
          const k = `GIANT inside ${(p as { unit?: string }).unit ?? p.kind} [${g.stumble > 0 ? 'stumble' : g.move}]`;
          pairs.set(k, (pairs.get(k) ?? 0) + 1);
        }
      }
    }
    const boxes: Box[] = [];
    for (const p of sim.track.propsBetween(g.s - 40, g.s + 120)) if (p.alive && VEH.has(p.kind)) boxes.push({ tag: (p.mover ? (p.oncoming ? 'oncoming ' : 'mover ') : 'parked ') + p.kind, s: p.s, d: p.d, hl: p.hl, hw: p.hw, moving: !!p.mover?.active });
    for (const u of sim.pursuit.units) if (u.alive && u.unit !== 'chopper' && u.unit !== 'spike' && Math.abs(u.s - g.s) < 120) boxes.push({ tag: 'police ' + u.unit, s: u.s, d: u.d, hl: u.hl, hw: u.hw, moving: true });
    for (const c of sim.escort.cruisers) if (c.active) boxes.push({ tag: 'escort', s: c.s, d: c.d, hl: TUNING.escort.hl, hw: TUNING.escort.hw, moving: true });
    let any = false;
    for (let a = 0; a < boxes.length; a++)
      for (let b = a + 1; b < boxes.length; b++) {
        const A = boxes[a], B = boxes[b];
        if (!A.moving && !B.moving) continue;
        if (Math.abs(A.s - B.s) < (A.hl + B.hl) * 0.85 && Math.abs(A.d - B.d) < (A.hw + B.hw) * 0.85) {
          const k = [A.tag, B.tag].sort().join(' × ');
          pairs.set(k, (pairs.get(k) ?? 0) + 1);
          any = true;
        }
      }
    if (any) bad++;
  }
}
console.log(`overlap in ${bad} of ${frames} sampled frames (${((bad / frames) * 100).toFixed(2)}%)`);
for (const [k, v] of [...pairs].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`  ${String(v).padStart(5)}  ${k}`);
