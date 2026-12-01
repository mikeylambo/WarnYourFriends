// Spike fairness census (2026-12-01): every spike strip that hits him in N Story runs (bot), and whether a lane
// round it was open when it unrolled. Usage: npx tsx tools/spike-census.ts [N]
import { enableProto } from '../src/tuning';
import { Sim } from '../src/sim/sim';
import { Bot } from '../src/sim/bot';

enableProto();
const N = Number(process.argv[2] ?? 40);
let deployed = 0, hits = 0, boxed = 0, twoLane = 0;
for (let seed = 9000; seed < 9000 + N; seed++) {
  const sim = new Sim({ seed, growth: true });
  const bot = new Bot(sim);
  const blocked = new Map<number, boolean>();
  for (let i = 0; i < 60 * 420 && sim.live; i++) {
    const ev = sim.step(bot.input());
    for (const e of ev) {
      if (e.type === 'tell' && e.kind === 'spike') {
        deployed++;
        const u = sim.pursuit.units.find((x) => x.id === e.id)!;
        const L = sim.track.lanesAt(u.s);
        if (L === 2) twoLane++;
        // Every other lane has something solid within ±5m of the strip: no way round.
        const others = Array.from({ length: L }, (_, l) => l).filter((l) => l !== u.lane);
        const shut = others.every((l) => sim.track.propsBetween(u.s - 5, u.s + 5).some((p) => p.alive && sim.rankOf(p) > sim.smashRank() && Math.abs(p.d - sim.track.laneCenter(l)) < p.hw + 1));
        blocked.set(e.id, shut);
        if (shut && process.env.WHY) console.log(seed, sim.time.toFixed(1), 'L', L, 'lane', u.lane, 'g.lane', sim.giant.lane, 'ahead', (u.s - sim.giant.s).toFixed(1), sim.track.propsBetween(u.s - 5, u.s + 5).filter((p) => p.alive && p.kind !== 'scoop').map((p) => `${p.kind}/${p.cls}${p.mover ? (p.oncoming ? ' onc' : ' mov') : ''}${p.shift ? ' shift' : ''} ds ${(p.s - u.s).toFixed(1)} lane ${Math.floor(p.d / 4)}`).join('; '), sim.pursuit.units.filter((x) => x.alive && x.unit !== 'chopper' && Math.abs(x.s - u.s) < 6 && x !== u).map((x) => x.unit).join(','));
      }
      if (e.type === 'spiked') {
        hits++;
        if (blocked.get(e.id)) boxed++;
      }
    }
  }
}
console.log({ deployed, twoLane, hits, unavoidable: boxed });
