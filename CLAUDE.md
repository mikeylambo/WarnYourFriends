# CLAUDE.md — Warn Your Friends

This file is the law for anyone (human or agent) building this repo. The design source of truth is [`docs/GDD-v0.3-lane-runner.md`](docs/GDD-v0.3-lane-runner.md) (v0.3 Lane Runner), which supersedes the listed sections of [`docs/GDD.md`](docs/GDD.md) (Build Handoff v0.2); everything else in v0.2 stands. Build-time calls go in [`DECISIONS.md`](DECISIONS.md).

## Current phase

**Phase 3 — Depth**: the five-segment run with the Producer's Meeting, and the upgrade pool (DECISIONS 2026-11-17: abilities Leap, The Stare, Breakaway, Prime Time, Shoulder Check, levels I–III; passives Thick Skin, Second Wind, Crowd Pleaser, Slipstream, Overdrive, Short Fuse, Ground Zero), with the Local News Awards unlocking Breakaway, Slipstream and outfits. The core loop is the Rampage loop (Stride base gear, a meter cashed in for Rampage; DECISIONS 2026-11-17), with a difficulty curve by segment and a guided first broadcast. Phase 2 (one full broadcast: pursuit, Ratings/Heat/Pin, sign-off, busted, recap), broadcast escalation and road variety are done. The 0c feel check passed (Mike, 2026-11-12). Phase 1 Foundation: the game now runs inside the SLU Web Shell (private repo, pinned by commit; see DECISIONS 2026-11-13). The shell's AGENTS.md constitution applies. Never vendor the shell into this public repo.

## Rules

1. **Protect the run's feel first, the broadcast joke second** (§44–45). When in doubt, pick the option that keeps the giant moving and readable.
2. **Design Laws (§1) are hard constraints:** the giant never stops unless the player chooses to (speed floor 2 m/s, LOCKED); every destruction is readable from the chopper; the chyron never lies; pursuers never spawn on camera or within 40m (LOCKED); no combat system. **Screen-up law (LOCKED, v0.3):** travel points up the screen within ±35° in every camera angle. **Distinctness from Sticker Runners (LOCKED, v0.3):** weight, destruction, spectacle; lanes are smashed across.
3. **All gameplay numbers live in `src/tuning.ts`** with a one-line reason. No magic numbers in sim or presentation code for anything the GDD specifies. LOCKED values (§31) change only with a GDD revision.
4. **Sim is independent of rendering** (§29): `src/sim/**` must not import `three`, the DOM or `window`. 60 Hz fixed step. Seeded `Rng` inside the sim; `Math.random()` only for cosmetics.
5. **Events drive presentation.** The sim emits `SimEvent`s; renderer, audio, camera and haptics react. Presentation never writes sim state.
6. **Placeholders swap without touching logic.** Greybox meshes and synth audio live behind `GiantView`, `WorldView` and `Audio`.
7. **`npm run gates` must pass before every commit** (typecheck, unit tests, 200-seed headless soak, build, E2E smoke).
8. **Prove exit conditions in a running build** (§41): screenshots, soak output or E2E evidence, not just passing unit tests.
9. **Open questions** (§46): use the working default and log it in `DECISIONS.md`. Same for any deviation from the GDD.
10. **No borrowed IP.** The giant, station, anchors and all identifiers are original. No real network branding. Tone: deadpan, never mean, never gory; nobody is ever shown hurt.

## Layout

```
src/tuning.ts        every number, with reasons
src/sim/             pure TS simulation (no three/DOM): chunks.ts (authored traffic chunks + the solver that proves each passable; prototype), sim.ts, track.ts (road zones + props, landmarks, fork branch), pursuit.ts (police units, chopper spotlight, police crashes, Police Net, Rolling Blockade, Car Carrier), show.ts (Ratings/Heat/Pin, spectacle chain + score), asks.ts (the producer's asks), run.ts (five-segment run, meeting offers, budget), escort.ts, bot.ts, rng.ts
src/anim/gait.ts     run cycle: pinned feet, two-bone IK, phase locked to distance (pure math, tested)
src/render/          three.js views: highway (zones, ramp), units (police), giant (greybox pose rig) + giantModel (Meshy skin, assets/giant/giant.glb), cruisers, pip (viewer video), camera rig + director, lighting (night/dusk/day), glow, silhouette test, palette, toon
src/broadcast/       headline generator (§21) + headlines.json word bank (pure TS, tested); coverage.ts (escalation ladder), viewers.json
src/mix.ts           the audio mix: every level as a dB knob (buses, music, sirens, rotor, a trim per sound), saved per browser, JSON export/import
src/mixPanel.ts      the mix panel (M, or Settings → Audio → Audio Mixer; any screen; hide before release): sliders, ▶ previews, Autopilot (the bot drives; the run never counts), Copy / Save / Paste / Reset
src/audio.ts         Web Audio, music/sfx/voice buses: authored SFX (assets/sfx, ElevenLabs) with synth fallback
src/input.ts         KBM, gamepad, touch → SimInput; rebindable keys, brake toggle
src/onboarding.ts    one-time control prompts at the moment they matter
src/awards.ts        the Local News Awards: lifetime counters, milestones, unlocks (upgrades, outfits)
src/glyphs.ts        button labels per device family (PS4: L1/R1/L2/✕), via the shell's glyph registry
src/leaderboard/     submission encode + server-side re-simulation (pure, shared with the API)
src/leaderboardClient.ts  the recap's board: post, top 10, your rank
server/              leaderboard API (Upstash Redis REST); tools/build-api.mjs bundles it to api/leaderboard.js
src/playlog.ts       playtest export: per-broadcast numbers kept locally, "Copy play data" on the recap (hide before release)
src/main.ts          bootstrap: WebGL check, then loads game.ts; boot errors shown on screen
src/game.ts          fixed-step loop, event presentation, window.__GAME
tools/soak.ts        headless N-seed soak: sim + gait + camera invariants (cadence, foot slide, screen-up, cuts, framing)
tools/soak-story.ts  Story soak under the shipping rules: never inside a vehicle outside Rampage, Law 1, vehicle overlap (in gates)
tools/e2e-smoke.mjs  headless Chromium smoke against the production build (E2E_URL= for a deployed URL)
tools/shots.mjs      evidence screenshots + silhouette numbers per angle and look
tools/shots-phase2.mjs  Phase 2 evidence: tells, zones, exit, recap
tools/shots-phase3.mjs  Phase 3 evidence: each ability mid-action (LEVEL=1–3)
tools/modelsheet.mjs    giant turnaround (side / Chase High / top down × tiers), dev page in tools/modelsheet/
tools/strip.mjs         stride strip: one tier, eight moments of a stride (side / chase); GREYBOX=1 for the old rig
tools/clips.mjs         compare candidate run clips (GLBs) on the giant, eight moments each
tools/shots-model.mjs   model pass evidence: tiers in game, cape on a lane change, PS4 HUD
tools/shots-title.mjs   title screen (desktop, phone, glide)
tools/filmstrip.mjs     slow-motion strip of an impact (smash-heavy, bounce, bounce-immovable)
tools/shots-onboarding.mjs  live budget, recap and meeting
tools/shots-recap.mjs   The 11 O'Clock Recap: through the real replay (its picture) and stepped, desktop and phones (ONLY=, SEED=)
tools/shots-cards.mjs   In-engine stand-in card art for a new upgrade (→ test-results/cards/; the real cards are painted)
tools/shots-rampage.mjs Rampage loop: the SA2-style opening, the meter filling / ready / in Rampage
tools/shots-caught.mjs  Caught: Brake held with police behind, the CAUGHT meter, then busted
tools/shots-signoff.mjs Sign-off outro: on the ramp, the swivel to Head-On, the cut to the replay
tools/shots-police.mjs  Police evidence: chopper spotlight sweep and lock, a police crash
tools/shots-gear.mjs    Gear tells: build-up, gear-up moment, Rampage dust
tools/shots-replay.mjs  Recap REPLAY in real time: lead-in, slow motion at the moment, recap after
tools/shots-chain.mjs   Spectacle combo counter: mid-chain and banked
tools/shots-asks.mjs    The producer's asks: panel, an ask landing, the recap list
tools/shots-fork.mjs    Forks: the exit sign and ramp on approach, the avenue after the cut
tools/shots-shoulder.mjs  Shoulder Check filmstrip: wind-up, drive, recover
tools/shots-hud.mjs     HUD (Direction D) in both palettes: desktop, phone landscape, phone portrait
tools/shots-landmarks.mjs  Landmarks: toll plaza, night market, roadworks, rush hour on approach (ONLY=, SEED_FROM=)
tools/shots-size.mjs    Giant size: growth at each gear, fixed and big at Rampage
tools/shots-vehicles.mjs  Vehicle sheet: every prop and police body from the chopper and side-on (dev page tools/modelsheet/vehicles.html)
tools/gifs.mjs          Store GIFs (itch): bot-driven clips stepped at 15 fps → store/itch/gifs
tools/shots-awards.mjs  Awards screen, and the giant in each outfit (side-on)
tools/shots-a11y.mjs    HUD in play, a control prompt, Settings → Controls, HUD Size 130%
tools/shots-bridge.mjs  Bridge furniture: a merge sign and lamps on the parapet, not over the water
tools/shots-events.mjs  Traffic events: Police Net closing (BOXED IN meter), Rolling Blockade with the armored truck, Car Carrier dropping cars (ONLY=)
tools/shots-story.mjs   Story: Tonight's Rundown card, the two-way tunnel, the run-end dissolve
tools/story-balance.ts  Story balance: the bot plays N Story runs; finish rate, how runs end, hits/min per district
tools/perf-draws.mjs    Draw-call budget: every WebGL draw per frame through a Story run (phone landscape); viewer video on vs off
tools/chyron-census.ts  Chyron census: every headline that airs over N bot Story runs, by red label and line
tools/overlaps.ts       Vehicle overlap census: every pair of vehicles whose footprints overlap, by kind (N Story runs; ENDLESS=1, SLOPPY=1)
tools/rc-walk.mjs       RC walkthrough: every menu, a full Story run, replay, recap (desktop + phone landscape) → docs/evidence/rc/, all console errors
tools/pad-loop.mjs      Controller and touch parity: the whole loop with only a gamepad (Story, Daily) and only touch (Story)
tools/ramp-census.ts    Contact census: vehicles surviving inside him in Rampage, or him inside one outside it (sloppy bot)
tools/spike-census.ts   Spike fairness: strips that hit him, and whether a lane round them was open
tools/shots-endless.mjs Endless evidence: the timed ask on the panel with its clock, an ask landing (desktop, phone)
tools/endless-check.ts  Endless: N bot runs; length, district laps, timed asks landed/missed by kind
```

## Deploys

Vercel builds only the production branch `claude/new-session-cxrh92` (`vercel.json` `ignoreCommand`; `GITHUB_TOKEN` for the private shell is production-only). **After every push to the working branch, fast-forward `claude/new-session-cxrh92` to it and push** (Mike, 2026-11-15), so the live site always has the latest build.

## Commands

```bash
npm install
npm run dev        # play locally
npm run gates      # everything that must pass before a commit
```
