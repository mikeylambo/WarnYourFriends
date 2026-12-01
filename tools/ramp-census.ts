// Rampage census (2026-12-01): every tick a vehicle survives inside his body during Rampage (it should smash), and
// every tick he's inside one he can't smash outside Rampage. Story rules, bot plus a careless lane change now and then.
// Usage: npx tsx tools/ramp-census.ts [N]
import { enableProto } from '../src/tuning';
import { Sim } from '../src/sim/sim';
import { Bot } from '../src/sim/bot';

enableProto();
const N = Number(process.argv[2] ?? 20);
const VEH = new Set(['car', 'van', 'newsvan', 'foodtruck', 'compact', 'cruiser', 'suv', 'truck', 'bus', 'armored', 'carrier', 'dozer']);
const out = new Map<string, number>();
const ex: string[] = [];
for (let seed = 3000; seed < 3000 + N; seed++) {
  const sim = new Sim({ seed, growth: true });
  const bot = new Bot(sim);
  for (let i = 0; i < 60 * 420 && sim.live; i++) {
    const inp = bot.input();
    if (i % 50 === 0) inp.lane = ((i * 7919 + seed) % 3) - 1;
    sim.step(inp);
    const g = sim.giant;
    if (g.air > 0) continue;
    const r = sim.radius();
    const things = [...sim.track.propsBetween(g.s - r - 8, g.s + r + 8).filter((p) => VEH.has(p.kind)).map((p) => ({ p, tag: p.kind + (p.mover ? '(moving)' : '') })), ...sim.pursuit.solidBetween(g.s - r - 8, g.s + r + 8).map((u) => ({ p: u, tag: 'police ' + u.unit }))];
    for (const { p, tag } of things) {
      if (!p.alive) continue;
      const ds = g.s - Math.max(p.s - p.hl, Math.min(g.s, p.s + p.hl)), dd = g.d - Math.max(p.d - p.hw, Math.min(g.d, p.d + p.hw));
      if (ds * ds + dd * dd >= (r * 0.6) ** 2) continue;
      const k = `${sim.inRampage ? 'RAMPAGE survives' : 'inside (no Rampage)'}: ${tag} [${g.stumble > 0 ? 'stumble' : g.move ?? 'run'}]`;
      out.set(k, (out.get(k) ?? 0) + 1);
      if (ex.length < 8) ex.push(`seed ${seed} t=${sim.time.toFixed(2)} ${k}`);
    }
  }
}
for (const [k, v] of [...out].sort((a, b) => b[1] - a[1])) console.log(String(v).padStart(5), k);
console.log(ex.join('\n'));
if (!out.size) console.log('none');
