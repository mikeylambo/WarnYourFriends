import { TUNING } from '../tuning';
import { clamp } from './math';
import { Rng } from './rng';
import type { Track } from './track';
import type { GiantState } from './types';

/**
 * Phase 0c escort: 2–3 police cruisers trailing the giant with lights and
 * sirens. They follow the path the giant actually ran (so it's clear), hold a
 * trail gap, never catch up and never attack. Pursuit AI is Phase 2.
 *
 * They don't touch the giant or props; they're sim-side so the soak can prove
 * the LOCKED spawn rule (never within 40m, never on camera) and the gap floor.
 */
export interface Cruiser {
  id: number;
  active: boolean;
  /** Sim time this cruiser joins. */
  joinAt: number;
  s: number;
  d: number;
  speed: number;
  /** Current side offset from the giant's path (m). */
  off: number;
  /** Side offset this cruiser wants when the road allows it. */
  side: number;
  trail: number;
  /** Held behind something in its lane this tick: it can't reach him, so it doesn't count as on his tail. */
  stuck?: boolean;
}

export class Escort {
  readonly cruisers: Cruiser[] = [];
  /** Giant's path: lateral offset `d` sampled along `s`, oldest first. */
  private pathS: number[] = [];
  private pathD: number[] = [];

  /** Police units on the road (pursuit), so the escort steers round them too. */
  solid: (s0: number, s1: number) => { s: number; hl: number; d: number; hw: number; alive: boolean }[] = () => [];

  constructor(seed: number, private track: Track) {
    const E = TUNING.escort;
    const rng = new Rng((seed ^ 0xe5c0e5c0) >>> 0);
    let t = rng.range(E.firstJoin[0], E.firstJoin[1]);
    const sides = [0, 1, -1];
    for (let i = 0; i < E.count; i++) {
      this.cruisers.push({ id: i, active: false, joinAt: t, s: 0, d: 0, speed: 0, off: 0, side: sides[i % 3] * E.sideOffset, trail: E.trail[i] ?? E.trail[E.trail.length - 1] + 7 * i });
      t += rng.range(E.joinGap[0], E.joinGap[1]);
    }
  }

  /** Giant's lateral offset where it was at `s` (interpolated). */
  pathAt(s: number): number {
    const S = this.pathS;
    const n = S.length;
    if (n === 0) return 0;
    if (s <= S[0]) return this.pathD[0];
    if (s >= S[n - 1]) return this.pathD[n - 1];
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (S[mid] <= s) lo = mid;
      else hi = mid;
    }
    const f = (s - S[lo]) / Math.max(1e-9, S[hi] - S[lo]);
    return this.pathD[lo] + (this.pathD[hi] - this.pathD[lo]) * f;
  }

  /** Is a live prop in the way of a cruiser at (s, d)? */
  private blocked(s: number, d: number): boolean {
    for (const p of this.track.propsBetween(s - 4, s + 10)) {
      if (Math.abs(p.d - d) < p.hw + 1.1) return true;
    }
    for (const p of this.solid(s - 4, s + 10)) {
      if (p.alive && Math.abs(p.d - d) < p.hw + 1.1) return true;
    }
    // Oncoming traffic closes at both speeds: a lane with one coming is blocked from much further out (2026-11-25:
    // escort cruisers drove through oncoming cars).
    return this.oncomingIn(s, d);
  }

  private oncomingIn(s: number, d: number): boolean {
    for (const p of this.track.propsBetween(s - 4, s + TUNING.escort.oncomingLook)) {
      if (p.alive && p.oncoming && Math.abs(p.d - d) < p.hw + 1.1) return true;
    }
    return false;
  }

  /** Something solid in the lane right in front of its nose (within `convoyGap` + a car)? */
  private blockedAhead(s: number, d: number): boolean {
    const E = TUNING.escort;
    const near = [...this.track.propsBetween(s, s + E.hl + 6), ...this.solid(s, s + E.hl + 6)];
    return near.some((p) => p.alive && Math.abs(p.d - d) < p.hw + E.hw && p.s - p.hl > s && p.s - p.hl < s + E.hl * 2 + E.convoyGap) || this.oncomingIn(s, d);
  }

  /** Something solid between this cruiser's nose and him in its lane: it can't be on his tail (2026-12-01: a cruiser
   *  that had driven through a car counted as catching him; an unfair bust). */
  private between(c: Cruiser, g: GiantState): boolean {
    const E = TUNING.escort;
    return this.track.propsBetween(c.s + E.hl, g.s).some((p) => p.alive && Math.abs(p.d - c.d) < p.hw + E.hw && p.s > c.s);
  }

  /** Would a cruiser at (s, d) overlap anything solid? */
  private overlaps(s: number, d: number): boolean {
    const E = TUNING.escort;
    const hit = (p: { s: number; hl: number; d: number; hw: number; alive: boolean }) => p.alive && Math.abs(p.s - s) < p.hl + E.hl && Math.abs(p.d - d) < p.hw + E.hw;
    return this.track.propsBetween(s - E.hl - 6, s + E.hl + 6).some(hit) || this.solid(s - E.hl - 6, s + E.hl + 6).some(hit);
  }

  /** Returns ids of cruisers that joined this tick. */
  /**
   * Caught, by the escort (Mike, 2026-11-17: "sometimes I can still hold down for 5-10s and not get caught"):
   * only pursuit cruisers could catch him, and often none was near. Now while he crawls (under `caught.below`)
   * the escort's lead cruiser runs him down to `escortGap` m behind, nose to his heels, and counts as on his tail.
   */
  tailing(g: GiantState): boolean {
    const C = TUNING.pursuit.caught;
    return this.cruisers.some((c) => c.active && !c.stuck && g.s - c.s <= C.escortGap + C.reach && Math.abs(c.d - g.d) < TUNING.lanes.width && !this.between(c, g));
  }

  step(dt: number, time: number, g: GiantState): number[] {
    const C = TUNING.pursuit.caught;
    const crawl = g.speed < (TUNING.proto.on ? TUNING.proto.caughtBelow : C.below) && g.air <= 0;
    const E = TUNING.escort;
    const joined: number[] = [];
    const S = this.pathS;
    if (S.length === 0 || g.s - S[S.length - 1] >= 0.5) {
      S.push(g.s);
      this.pathD.push(g.d);
    }
    const keep = g.s - E.spawnBehind - 30;
    let drop = 0;
    while (drop < S.length - 2 && S[drop] < keep) drop++;
    if (drop > 64) {
      S.splice(0, drop);
      this.pathD.splice(0, drop);
    }

    for (const c of this.cruisers) {
      if (!c.active) {
        if (time < c.joinAt || g.s < E.spawnBehind + 1) continue;
        c.active = true;
        c.s = g.s - E.spawnBehind;
        c.speed = g.speed + E.closeSpeed;
        c.off = 0;
        c.d = this.pathAt(c.s);
        joined.push(c.id);
        continue;
      }
      const gap = g.s - c.s;
      // Crawling: the lead cruiser runs him down (the others close up behind it).
      const lead = crawl && c.id === this.leadId(g);
      const trail = lead ? C.escortGap : c.trail;
      const close = crawl ? C.runDown : E.closeSpeed;
      const want = g.speed + clamp((gap - trail) / E.holdTau, -close, close);
      c.speed += (want - c.speed) * Math.min(1, dt / 0.25);
      c.speed = Math.max(0, c.speed);
      const s0 = c.s;
      c.s += c.speed * dt;
      // Never catch up: hard floor on the gap.
      // Never closer than the run-down gap; inside the usual floor (after a crawl) it drops back smoothly, no jump.
      if (g.s - c.s < C.escortGap) {
        c.s = g.s - C.escortGap;
        c.speed = Math.min(c.speed, g.speed);
      } else if (!lead && g.s - c.s < E.minGap) c.speed = Math.min(c.speed, g.speed * 0.85);
      const base = this.pathAt(c.s);
      const w = this.track.widthAt(c.s);
      let target = !lead && c.side !== 0 && !this.blocked(c.s, base + c.side) ? c.side : 0;
      // His line is blocked ahead (a car pulled into it after he passed), or the move (the gap floor included, which
      // used to jump it forward) would put it inside something: it waits where it was, never through it (Mike,
      // 2026-11-24 and 2026-12-01: cars through cars, and a cruiser through traffic boxing him in).
      c.stuck = this.blockedAhead(s0, base + target) || (this.overlaps(c.s, base + c.off) && !this.overlaps(s0, c.d)); // already inside: let it drive out
      if (c.stuck) {
        // Held where it was, but never inside the gap floor (he can be pushed back toward it): back is always open.
        c.s = Math.min(s0, g.s - C.escortGap);
        c.speed = 0;
      }
      c.off += clamp(target - c.off, -E.sideSpeed * dt, E.sideSpeed * dt);
      if (c.off !== 0 && this.blocked(c.s, base + c.off)) c.off += clamp(-c.off, -E.sideSpeed * 2 * dt, E.sideSpeed * 2 * dt);
      c.d = clamp(base + c.off, 1.2, Math.max(1.2, w - 1.2));
    }
    return joined;
  }

  /** The active cruiser closest behind him. */
  private leadId(g: GiantState): number {
    let id = -1;
    let best = Infinity;
    for (const c of this.cruisers) if (c.active && g.s - c.s < best) { best = g.s - c.s; id = c.id; }
    return id;
  }
}
