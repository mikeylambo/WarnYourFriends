// Endless check (2026-11-30): N bot endless runs; how long they last, laps of the district loop, timed asks landed/failed.
// Usage: npx tsx tools/endless-check.ts [N]
import { enableProto, TUNING } from '../src/tuning';
import { Sim } from '../src/sim/sim';
import { Bot } from '../src/sim/bot';

enableProto();
const N = Number(process.argv[2] ?? 10);
const by = new Map<string, [number, number]>();
for (let seed = 5000; seed < 5000 + N; seed++) {
  const sim = new Sim({ seed, growth: true, endless: true });
  const bot = new Bot(sim);
  const seen: string[] = [];
  for (let i = 0; i < 60 * 900 && sim.live; i++) {
    sim.step(bot.input());
    const d = sim.track.segmentAt(sim.giant.s).district;
    if (d !== undefined && seen[seen.length - 1] !== TUNING.proto.story.districts[d].name) seen.push(TUNING.proto.story.districts[d].name);
  }
  const L = sim.asks.list;
  for (const a of L) {
    const k = a.id.split('#')[0];
    const v = by.get(k) ?? [0, 0];
    v[a.done ? 0 : 1]++;
    by.set(k, v);
  }
  console.log(`seed ${seed}: ${Math.round(sim.time)}s, ${(sim.giant.s / 1000).toFixed(1)} km, lap ${sim.track.lap}, districts ${seen.length}, asks ${L.filter((a) => a.done).length}/${L.length} landed`);
}
for (const [k, [d, f]] of by) console.log(`  ${k.padEnd(12)} landed ${d}  missed ${f}`);
