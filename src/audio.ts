/// <reference types="vite/client" />
import { TUNING, type MassClass } from './tuning';
import { lin, onMixChange, type SfxKind } from './mix';
export type { SfxKind };

/**
 * Authored sound effects (ElevenLabs, 2026-11-15): `src/assets/sfx/<kind>-<take>.mp3`, trimmed,
 * peak-normalised to -1 dBFS, mono 96 kbps. Each kind has one or more takes; a call plays a random
 * take with a little pitch jitter. Kinds without a file (or before they decode) use the synth below.
 */
/** Spatial mix numbers (presentation): pan reaches full width this far across (m), never hard-panned; level falls off past `near`. */
const SPATIAL = { panWidth: 14, panMax: 0.85, near: 6, falloff: 28, duckDepth: 0.45, duckHold: 0.9 };

const SFX_FILES = import.meta.glob('./assets/sfx/*.mp3', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
/** Music (Suno, Mikey Lambo, 2026-11-26): the in-game theme loops under the run, the busted theme plays once. */
const MUSIC_FILES = import.meta.glob('./assets/music/{game-theme,busted,sign-off,title}.mp3', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
/**
 * Levels (the 2026-11-27 balance pass, measured on the master with the real files; Mike's mix panel moves them):
 * all in `src/mix.ts` as dB knobs: `lin('music.theme')` and so on. The loops are peak-normalised at -3 dBFS, so the
 * knobs set how loud they sit. The run theme is about -28 dBFS mean in the groove, each siren about -28.5 alone, the
 * rotor about -33 at rest and -30.5 at Rampage; the cues a player must hear (tells, whoop, spotlight lock) sit at
 * about -14 to -19, and the rest follow in the play() calls. Why: the recorded theme had come in ~8 dB hotter than the
 * old synth bed that every older SFX was tuned against, and buried the new sounds.
 */
/** Siren loop → its knob. */
const SIREN_KNOB: Record<string, string> = { 'siren-wail-loop': 'amb.sirenWail', 'siren-yelp-loop': 'amb.sirenYelp', 'siren-hilo-loop': 'amb.sirenHilo' };
/**
 * The in-game theme (stems mixed by hand, 103 BPM): an intro of six bars plays once, then bars 7–14 loop. The file
 * ends exactly at bar 14's end, with a 60 ms equal-power crossfade into the audio before the loop start baked into its
 * last samples, so the wrap is seamless. `loopStart` is bar 7 (s); the loop end is the end of the buffer.
 */
const THEME_LOOP_START = 14.098571;
/** Siren voice per cruiser slot → its loop (wail, yelp, hi-lo). */
const SIREN_LOOPS = ['siren-wail-loop', 'siren-yelp-loop', 'siren-hilo-loop'] as const;

/**
 * Audio: authored samples where they exist (SFX_FILES), Web Audio synthesis for the rest.
 * §29: separate music, SFX and voice buses. §26: footfalls are the brand;
 * Phase 5 replaces these with authored sounds without touching callers.
 */
export class Audio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  readonly buses: Record<'music' | 'sfx' | 'voice', GainNode> = {} as never;
  private noiseBuf!: AudioBuffer;
  private rotor: { gain: GainNode; synth: AudioNode; sample: GainNode | null } | null = null;
  private lastWhip = 0;
  private sirens: GainNode[] = [];
  private sirenPans: StereoPannerNode[] = [];
  /** Each siren's synth voice (cut when its recorded loop is in) and the level it's scaled by. */
  private sirenSynth: AudioNode[] = [];
  private sirenK: number[] = [];
  /** Which mix knob each siren voice follows (null while it is still the synth). */
  private sirenKnob: (string | null)[] = [];
  private rotorLevel = 0;
  /** The run theme is meant to be heard (a broadcast is live and hasn't ended). */
  private themeUp = false;
  /** The in-game theme loop (null until decoded; the synth bed plays until then) and the gain under it. */
  private theme: { src: AudioBufferSourceNode | null; gain: GainNode } | null = null;
  private music = new Map<string, AudioBuffer>();
  /** The title theme: loops while the menus are up, straight to the master so the cover's hush doesn't mute it. */
  private title: { gain: GainNode; src: AudioBufferSourceNode | null } | null = null;
  private titleWant = false;
  /** A one-shot song in flight (busted, sign-off): stopped by the next broadcast or the menus. */
  private song: { name: string; src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private bed: { next: number; step: number; timer: number } | null = null;
  /** Rampage layer on the music bus (driving kick, 16th hats, brass stabs): in at Rampage, out when it's lost. */
  private rampLayer: GainNode | null = null;
  private gear = 0;
  /**
   * Spatial mix (Mike, 2026-11-15): the listener is the giant; left/right is the camera's screen-right,
   * so a honk left of him on screen comes from the left in any camera angle; farther is quieter.
   */
  private listener = { x: 0, z: 0, rx: 1, rz: 0 };
  /** Where the sound being built right now goes (a panner for a positioned sound, else the SFX bus). */
  private route: AudioNode | null = null;
  private out(): AudioNode {
    return this.route ?? this.buses.sfx;
  }
  /** Called every frame: the giant's position and the camera's screen-right on the ground. */
  setListener(x: number, z: number, rightX: number, rightZ: number) {
    const n = Math.hypot(rightX, rightZ) || 1;
    this.listener = { x, z, rx: rightX / n, rz: rightZ / n };
  }
  /** Pan (−1..1) and level for a sound at world (x, z). Public for the E2E check. */
  placeOf(x: number, z: number): { pan: number; gain: number } {
    const L = this.listener;
    const dx = x - L.x;
    const dz = z - L.z;
    const across = dx * L.rx + dz * L.rz;
    const dist = Math.hypot(dx, dz);
    return { pan: Math.max(-1, Math.min(1, across / SPATIAL.panWidth)) * SPATIAL.panMax, gain: 1 / (1 + Math.max(0, dist - SPATIAL.near) / SPATIAL.falloff) };
  }
  /** Build one sound at a world position: everything `make` creates goes through its own panner. */
  private at(pos: { x: number; z: number } | undefined, make: () => void) {
    if (!pos || !this.ctx) return make();
    const { pan, gain } = this.placeOf(pos.x, pos.z);
    const g = this.ctx.createGain();
    g.gain.value = gain;
    const p = this.ctx.createStereoPanner();
    p.pan.value = pan;
    g.connect(p).connect(this.buses.sfx);
    this.route = g;
    try {
      make();
    } finally {
      this.route = null;
    }
    // The nodes are released when the sounds feeding them end (no references kept).
  }
  /** Stingers duck the effects for a moment so the news cue cuts through. */
  private duck(depth: number, hold: number) {
    if (!this.ctx || this.hushed) return; // never un-hush: the duck's recovery would bring the bus back up
    const t = this.ctx.currentTime;
    const g = this.buses.sfx.gain;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(this.vol.sfx * lin('bus.sfx') * depth, t, 0.03);
    g.setTargetAtTime(this.vol.sfx * lin('bus.sfx'), t + hold, 0.25);
  }

  /** Decoded takes per kind (filled after unlock). */
  private samples = new Map<string, AudioBuffer[]>();

  /** Fetch and decode every take once; calls fall back to the synth until theirs are in. */
  private loadSamples() {
    for (const [path, url] of Object.entries(SFX_FILES)) {
      const kind = path.replace(/^.*\/|-[a-z]\.mp3$/g, '');
      fetch(url)
        .then((r) => r.arrayBuffer())
        .then((b) => this.ctx!.decodeAudioData(b))
        .then((buf) => {
          const list = this.samples.get(kind) ?? [];
          list.push(buf);
          this.samples.set(kind, list);
          this.attachLoop(kind);
        })
        .catch((e) => console.warn(`sfx ${path} failed to load:`, e));
    }
    for (const [path, url] of Object.entries(MUSIC_FILES)) {
      const name = path.replace(/^.*\/|\.mp3$/g, '');
      fetch(url)
        .then((r) => r.arrayBuffer())
        .then((b) => this.ctx!.decodeAudioData(b))
        .then((buf) => {
          this.music.set(name, buf);
          if (name === 'game-theme') this.startTheme();
          if (name === 'title') this.syncTitle();
        })
        .catch((e) => console.warn(`music ${path} failed to load:`, e));
    }
  }

  /** A recorded loop has decoded: it takes over from its synth voice (sirens, rotor). */
  private attachLoop(kind: string) {
    const c = this.ctx;
    const buf = this.samples.get(kind)?.[0];
    if (!c || !buf) return;
    const loop = () => {
      const src = c.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      return src;
    };
    const slot = (SIREN_LOOPS as readonly string[]).indexOf(kind);
    if (slot >= 0) {
      // One slot per cruiser, each its own voice; cruisers beyond the third share these in turn.
      for (let i = slot; i < this.sirens.length; i += SIREN_LOOPS.length) {
        const src = loop();
        src.connect(this.sirens[i]);
        src.start(0, Math.random() * buf.duration);
        this.sirenSynth[i].disconnect();
        this.sirenKnob[i] = SIREN_KNOB[kind];
        this.sirenK[i] = lin(SIREN_KNOB[kind]);
      }
    } else if (kind === 'rotor-loop' && this.rotor && !this.rotor.sample) {
      const g = c.createGain();
      g.gain.value = this.rotorGain(this.rotorLevel);
      const src = loop();
      src.connect(g).connect(this.buses.sfx);
      src.start();
      this.rotor.synth.disconnect();
      this.rotor.sample = g;
    }
  }

  /** The in-game theme: loops on the music bus; the synth bed stands down. Called when it has decoded. */
  private startTheme() {
    const c = this.ctx;
    const buf = this.music.get('game-theme');
    if (!c || !buf || this.theme) return;
    const gain = c.createGain();
    gain.gain.value = 0;
    gain.connect(this.buses.music);
    this.theme = { src: null, gain };
    this.restartTheme();
  }

  /** Menus up (true) or a broadcast live (false): the title theme plays over the menus, the run theme under the broadcast. */
  setTitle(on: boolean) {
    if (on === this.titleWant) return;
    this.titleWant = on;
    this.themeUp = !on;
    if (on) this.stopSong();
    if (this.theme && this.ctx) {
      const g = this.theme.gain.gain;
      const t = this.ctx.currentTime;
      g.cancelScheduledValues(t);
      g.setTargetAtTime(on ? 0 : lin('music.theme'), t, 0.15);
    }
    this.syncTitle();
  }
  /** Start or stop the title loop to match what's wanted (once the context is up and the file has decoded). */
  private syncTitle() {
    const c = this.ctx;
    const buf = this.music.get('title');
    if (!c || !buf) return;
    if (!this.title) {
      const gain = c.createGain();
      gain.gain.value = 0;
      gain.connect(this.master);
      this.title = { gain, src: null };
    }
    const T = this.title;
    const level = this.titleWant ? 0.55 * this.vol.music * lin('bus.music') * lin('music.title') : 0;
    if (this.titleWant && !T.src) {
      const src = c.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.connect(T.gain);
      src.start();
      T.src = src;
    }
    T.gain.gain.cancelScheduledValues(c.currentTime);
    T.gain.gain.setTargetAtTime(level, c.currentTime, this.titleWant ? 0.4 : 0.2);
    if (!this.titleWant && T.src) {
      const old = T.src;
      T.src = null;
      old.stop(c.currentTime + 1.2); // after the fade-out
    }
  }

  /** The recap of a clear: the sign-off theme, once. The run theme is already out; leaving the recap stops it. */
  signOff() {
    const c = this.ctx;
    const buf = this.music.get('sign-off');
    if (!this.ready || !c || !buf || this.song?.name === 'sign-off') return;
    this.stopSong();
    const src = c.createBufferSource();
    src.buffer = buf;
    const gain = c.createGain();
    gain.gain.value = lin('music.signOff');
    src.connect(gain).connect(this.buses.music);
    src.start();
    this.song = { name: 'sign-off', src, gain };
  }
  private stopSong() {
    const c = this.ctx;
    if (!c || !this.song) return;
    const { src, gain } = this.song;
    this.song = null;
    gain.gain.setTargetAtTime(0, c.currentTime, 0.12);
    try {
      src.stop(c.currentTime + 0.6);
    } catch { /* already ended */ }
  }

  /** Back to the top of the theme (a new broadcast): a few ms fade-in so the cut is clean. */
  restartTheme() {
    this.stopSong();
    const c = this.ctx;
    const buf = this.music.get('game-theme');
    if (!c || !buf || !this.theme) return;
    try {
      this.theme.src?.stop();
    } catch { /* already stopped */ }
    const src = c.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.loopStart = THEME_LOOP_START;
    src.loopEnd = buf.duration;
    this.theme.gain.gain.cancelScheduledValues(c.currentTime);
    this.themeUp = !this.titleWant;
    this.theme.gain.gain.setValueAtTime(this.titleWant ? 0 : lin('music.theme'), c.currentTime);
    src.connect(this.theme.gain);
    src.start();
    this.theme.src = src;
  }

  /** Kinds with at least one decoded take, and how many takes (E2E / debug). */
  loadedKinds(): Record<string, number> {
    return Object.fromEntries([...this.samples].map(([k, v]) => [k, v.length]));
  }

  /** Play a take of `kind`: false when none is loaded (the caller plays its synth instead). */
  private play(kind: SfxKind, vol: number, rate = 1, jitter = 0.04, when = 0): boolean {
    const takes = this.samples.get(kind);
    if (!takes?.length || !this.ctx) return false;
    const c = this.ctx;
    const src = c.createBufferSource();
    src.buffer = takes[Math.floor(Math.random() * takes.length)];
    src.playbackRate.value = rate * (1 + (Math.random() * 2 - 1) * jitter);
    const g = c.createGain();
    g.gain.value = vol * lin(`sfx.${kind}`);
    src.connect(g).connect(this.out());
    src.start(c.currentTime + when);
    return true;
  }

  get ready(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  /** Must be called from a user gesture (autoplay policy). */
  unlock() {
    if (!this.ctx) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      this.ctx = new Ctx();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.8;
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 4;
      this.master.connect(comp).connect(this.ctx.destination);
      for (const k of ['music', 'sfx', 'voice'] as const) {
        const g = this.ctx.createGain();
        g.connect(this.master);
        this.buses[k] = g;
      }
      const len = this.ctx.sampleRate * 1.5;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      onMixChange(() => this.applyMix());
      this.loadSamples();
      this.startRotor();
      this.startSirens(3);
      this.startBed();
      this.applyVolumes();
      this.syncTitle();
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  private vol = { master: 0.8, music: 0.8, sfx: 0.9 };
  /** Shell settings: master / music / SFX volume (0..1). */
  setVolumes(master: number, music: number, sfx: number) {
    this.vol = { master: 0.8 * master, music, sfx };
    this.applyVolumes();
  }
  private applyVolumes() {
    if (!this.ctx) return;
    this.master.gain.value = this.vol.master;
    // Hushed (the cover art is up): every game bus is silent, the theme bed and the station's voice too (Mike, 2026-11-17:
    // nothing plays behind the main menu until the game starts or the attract broadcast shows).
    const on = this.hushed ? 0 : 1;
    // A duck's scheduled recovery must not override a mute or hush set after it (review #85).
    const now = this.ctx.currentTime;
    for (const b of [this.buses.music, this.buses.sfx, this.buses.voice]) b.gain.cancelScheduledValues(now);
    this.buses.music.gain.setTargetAtTime(0.55 * this.vol.music * lin('bus.music') * on, this.ctx.currentTime, 0.12);
    this.buses.sfx.gain.setTargetAtTime(this.vol.sfx * lin('bus.sfx') * on, this.ctx.currentTime, 0.12);
    this.buses.voice.gain.setTargetAtTime(on, this.ctx.currentTime, 0.12);
    if (this.title && this.titleWant) this.title.gain.gain.setTargetAtTime(0.55 * this.vol.music * lin('bus.music') * lin('music.title'), this.ctx.currentTime, 0.12);
  }

  /** The cover art hides the attract broadcast: all its sound (steps, sirens, rotor, theme, voice) waits until it shows or a broadcast starts. */
  private hushed = false;
  setHushed(h: boolean) {
    if (h === this.hushed) return;
    this.hushed = h;
    this.applyVolumes();
  }

  /** §8: pause freezes broadcast audio. */
  setPaused(p: boolean) {
    if (!this.ctx) return;
    if (p) void this.ctx.suspend();
    else void this.ctx.resume();
  }

  private noise(t: number, dur: number, filter: BiquadFilterType, freq: number, q: number, vol: number, freqEnd?: number) {
    const c = this.ctx!;
    const src = c.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = c.createBiquadFilter();
    f.type = filter;
    f.frequency.setValueAtTime(freq, t);
    if (freqEnd) f.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
    f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.out());
    src.start(t, Math.random() * 0.5, dur + 0.05);
  }

  private tone(t: number, dur: number, f0: number, f1: number, vol: number, type: OscillatorType = 'sine') {
    const c = this.ctx!;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.out());
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  /** §13 bass footfalls; §10 pitch drops on each tier. */
  footfall(tier: number) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    const base = [72, 60, 50][tier];
    const vol = [0.55, 0.75, 1.0][tier];
    // Rampage: a sub thump under every step, whatever plays on top (he's at his heaviest).
    if (tier === TUNING.tiers.length - 1) {
      const R = TUNING.rampageAudio;
      this.tone(t, R.subTime, R.subFrom, R.subTo, R.subVol);
    }
    // Heavier and lower each gear (§10: pitch drops on each tier).
    if (this.play('foot', [0.5, 0.7, 0.95][tier], [1.0, 0.9, 0.8][tier])) return;
    this.tone(t, 0.22 + tier * 0.05, base, base * 0.45, vol);
    this.noise(t, 0.07, 'lowpass', 500 - tier * 80, 0.7, 0.25 + tier * 0.12);
  }

  smash(cls: MassClass, pos?: { x: number; z: number }) {
    if (!this.ready) return;
    this.at(pos, () => this.smashAt(cls));
  }
  private smashAt(cls: MassClass) {
    const t = this.ctx!.currentTime;
    // Small smashes (Mike, 2026-11-17: "no SFX on breaking smaller objects at times"): their takes are quiet (medium
    // averages −27.6 dB vs −11 for heavy) and the hit lands ~0.2s in, so a crack goes under them at once, and they play louder.
    if (cls === 'light' || cls === 'medium') {
      const k = cls === 'medium' ? 1 : 0.7;
      this.noise(t, 0.09, 'bandpass', 1800, 0.9, 0.55 * k, 700);
      this.tone(t, 0.1, 160, 70, 0.35 * k);
    }
    const SV = TUNING.sfxLevels;
    if (cls !== 'immovable' && this.play(`smash-${cls}` as SfxKind, cls === 'heavy' ? SV.heavy : cls === 'medium' ? SV.medium : SV.light)) return;
    if (cls === 'medium') {
      // crunch
      this.noise(t, 0.22, 'bandpass', 1100, 0.8, 0.7, 400);
      this.tone(t, 0.18, 120, 50, 0.5);
    } else if (cls === 'heavy') {
      // metal crash + bass
      this.noise(t, 0.6, 'highpass', 2500, 0.5, 0.55, 1200);
      this.noise(t, 0.35, 'bandpass', 700, 2, 0.6, 300);
      this.tone(t, 0.5, 70, 32, 1.0);
      this.tone(t + 0.02, 0.3, 320, 180, 0.12, 'square');
    }
    // §13 low grunt on smashes
    this.tone(t + 0.01, 0.16, 110, 80, 0.18, 'sawtooth');
  }

  knock() {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    this.noise(t, 0.09, 'bandpass', 1600, 1.2, 0.35);
    this.tone(t, 0.08, 220, 120, 0.2, 'triangle');
  }

  bounce(pos?: { x: number; z: number }) {
    if (!this.ready) return;
    this.at(pos, () => this.bounceAt());
  }
  private bounceAt() {
    if (this.play('bounce', 0.9)) return;
    const t = this.ctx!.currentTime;
    // Dull, embarrassing "bwomp".
    this.tone(t, 0.35, 95, 55, 0.9);
    this.tone(t, 0.3, 180, 140, 0.15, 'triangle');
    this.noise(t, 0.12, 'lowpass', 300, 0.5, 0.5);
  }

  scrape(pos?: { x: number; z: number }) {
    if (!this.ready) return;
    this.at(pos, () => this.scrapeAt());
  }
  private scrapeAt() {
    if (this.play('scrape', 0.35, 1, 0.08)) return;
    this.noise(this.ctx!.currentTime, 0.12, 'bandpass', 2400, 3, 0.12);
  }

  /** Spectacle chain: a bright tick per stunt, pitched up by the multiplier. */
  chainTick(mult: number) {
    if (!this.ready) return;
    // The recorded tick, stepped up a half-fifth-ish per multiplier like the synth was.
    if (this.play('chain-tick', 0.9, Math.pow(2, (mult - 1) / 6), 0.01)) return;
    const t = this.ctx!.currentTime;
    const f = 520 * Math.pow(2, (mult - 1) / 6);
    this.tone(t, 0.12, f, f * 1.5, 0.07, 'square');
  }
  /** Chain banked (a till ring, bigger for a bigger multiplier) or dropped (a dull thud). */
  chainEnd(mult: number, dropped: boolean) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    if (dropped) {
      if (this.play('chain-drop', 0.6)) return;
      this.tone(t, 0.3, 160, 70, 0.18, 'sawtooth');
      return;
    }
    // A till ring, louder and a touch higher for a bigger multiplier.
    if (this.play('chain-bank', Math.min(0.9, 0.5 + mult * 0.08), 1 + Math.min(4, mult) * 0.02, 0.01)) return;
    if (this.play('banked', Math.min(0.85, 0.35 + mult * 0.1), 1 + Math.min(4, mult) * 0.03, 0.01)) return;
    for (let i = 0; i < Math.min(4, mult); i++) this.tone(t + i * 0.06, 0.25, 880 * Math.pow(1.26, i), 880 * Math.pow(1.26, i), 0.06, 'triangle');
  }

  /** Gear build-up: a short rising tick on each step of the last second before a gear-up (k 0..1). */
  gearTick(k: number) {
    if (!this.ready) return;
    if (this.play('gear-tick', 0.55 + k * 0.4, 0.9 + k * 0.5, 0.01)) return;
    const t = this.ctx!.currentTime;
    this.tone(t, 0.09, 420 + k * 520, 520 + k * 700, 0.05 + k * 0.05, 'triangle');
  }

  /**
   * The music follows the gear: at Rampage a layer drops in; losing Rampage cuts it with a power-down
   * sweep. `quiet` (a new broadcast, the end) cuts it without the sweep.
   */
  setGear(tier: number, quiet = false) {
    const top = tier === TUNING.tiers.length - 1;
    const was = this.gear === TUNING.tiers.length - 1;
    this.gear = tier;
    if (!this.ready || !this.rampLayer) return;
    const R = TUNING.rampageAudio;
    const t = this.ctx!.currentTime;
    const g = this.rampLayer.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(top ? R.layer : 0, t + (top ? R.fadeIn : R.fadeOut));
    if (was && !top && !quiet && !this.samples.get('rampage-off')?.length) {
      // Power-down: a falling saw through a closing filter, like the band running out of tape.
      const o = this.ctx!.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(220, t);
      o.frequency.exponentialRampToValueAtTime(40, t + 0.45);
      const lp = this.ctx!.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(2400, t);
      lp.frequency.exponentialRampToValueAtTime(200, t + 0.45);
      const v = this.ctx!.createGain();
      v.gain.setValueAtTime(0.09, t);
      v.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
      o.connect(lp).connect(v).connect(this.buses.music);
      o.start(t);
      o.stop(t + 0.55);
    }
  }

  tierUp(tier: number) {
    if (!this.ready) return;
    // Into Rampage: its own power-up, not the tier thump.
    if (tier >= TUNING.tiers.length - 1 && this.play('rampage-on', 1.1, 1, 0.02)) return;
    // Lower and bigger at Rampage.
    if (this.play('tierup', tier >= 2 ? 1 : 0.8, tier >= 2 ? 0.85 : 1, 0.02)) return;
    const t = this.ctx!.currentTime;
    this.noise(t, 0.45, 'bandpass', 300, 1.5, 0.35, 2600);
    this.tone(t, 0.35, 90 - tier * 12, 45 - tier * 6, 0.6);
  }

  tierDown() {
    if (!this.ready) return;
    // Losing Rampage (the gear is still Rampage until setGear follows): its own power-down.
    if (this.gear === TUNING.tiers.length - 1 && this.play('rampage-off', 1.2, 1, 0.02)) return;
    if (this.play('tierdown', 0.7)) return;
    const t = this.ctx!.currentTime;
    this.noise(t, 0.3, 'bandpass', 1400, 1.5, 0.2, 300);
  }

  shoulder() {
    if (!this.ready) return;
    if (this.play('shoulder', 0.85)) return;
    const t = this.ctx!.currentTime;
    this.noise(t, 0.25, 'lowpass', 900, 1, 0.6, 200);
    this.tone(t, 0.3, 140, 60, 0.6);
  }

  shove() {
    if (!this.ready) return;
    // Tiny "hup!" yelp: comic, not pained.
    const t = this.ctx!.currentTime;
    const f = 500 + Math.random() * 300;
    this.tone(t, 0.12, f, f * 1.4, 0.06, 'triangle');
  }

  // --- Phase 3 abilities (§17): semantic calls, synth placeholders ---
  /** Leap take-off: a heavy grunt of air. */
  leap() {
    if (!this.ready) return;
    if (this.play('leap', 0.85)) return;
    const t = this.ctx!.currentTime;
    this.noise(t, 0.35, 'bandpass', 400, 1.2, 0.4, 1800);
    this.tone(t, 0.25, 70, 140, 0.4);
  }
  /** Impact pass: a dodge, air ripping past (rising then falling, like a car passing close). */
  whoosh(pos?: { x: number; z: number }) {
    if (!this.ready) return;
    this.at(pos, () => this.whooshAt());
  }
  private whooshAt() {
    if (this.play('whoosh', 0.6, 1, 0.08)) return;
    const t = this.ctx!.currentTime;
    this.noise(t, 0.28, 'bandpass', 700, 1.6, 0.45, 2600);
  }
  /** Leap landing: the biggest thump in the game. */
  land() {
    if (!this.ready) return;
    if (this.play('land', 1)) return;
    const t = this.ctx!.currentTime;
    this.tone(t, 0.6, 55, 22, 1.0);
    this.noise(t, 0.5, 'lowpass', 700, 0.8, 0.8, 120);
  }
  /** The Stare: a low swell, then silence. */
  stare() {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    this.tone(t, 0.9, 110, 104, 0.35, 'triangle');
    this.tone(t + 0.05, 0.9, 165, 156, 0.18, 'triangle');
  }
  /** Breakaway: a low rushing launch (the landing uses the Leap's land). */
  breakaway() {
    if (!this.ready) return;
    if (this.play('leap', 0.9, 0.8)) return;
    const t = this.ctx!.currentTime;
    this.noise(t, 0.5, 'bandpass', 500, 0.8, 0.45, 2400);
    this.tone(t, 0.4, 70, 140, 0.3, 'sawtooth');
  }
  /** Prime Time: a run of camera shutters and flashes charging (every station's cameras swing to him). */
  primeTime() {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    for (let i = 0; i < 6; i++) {
      this.noise(t + i * 0.11 + Math.random() * 0.04, 0.04, 'highpass', 3000, 1, 0.25);
      this.tone(t + i * 0.11, 0.12, 2400, 5200, 0.03, 'sine');
    }
  }
  /** Ability button with nothing to do (cooling down / no car near): a soft dud. */
  dud() {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    this.tone(t, 0.1, 220, 180, 0.08, 'square');
  }

  /** §13 cape whip on turns. */
  capeWhip(intensity: number) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    if (t - this.lastWhip < 0.35) return;
    this.lastWhip = t;
    if (this.play('cape', 0.25 * intensity, 1, 0.1)) return;
    this.noise(t, 0.18, 'bandpass', 1800, 1.2, 0.12 * intensity, 600);
  }

  /** §26 rotor wash bed. */
  private startRotor() {
    const c = this.ctx!;
    const src = c.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 260;
    const chop = c.createGain();
    chop.gain.value = 0.5;
    const lfo = c.createOscillator();
    lfo.frequency.value = 7.5;
    const lfoGain = c.createGain();
    lfoGain.gain.value = 0.45;
    lfo.connect(lfoGain).connect(chop.gain);
    const g = c.createGain();
    g.gain.value = 0.12;
    src.connect(f).connect(chop).connect(g).connect(this.buses.sfx);
    src.start();
    lfo.start();
    this.rotor = { gain: g, synth: f, sample: null };
  }

  /** Phase 0c: car horn, two detuned square tones (deadpan, not angry). */
  honk(vol: number, pos?: { x: number; z: number }) {
    if (!this.ready) return;
    this.at(pos, () => this.honkAt(vol));
  }
  private honkAt(vol: number) {
    // Four recorded takes (sedan, van, truck, old compact), a little pitch spread so repeats don't match.
    if (this.play('honk', 0.45 * vol, 1, 0.08)) return;
    const c = this.ctx!;
    const t = c.currentTime;
    const dur = 0.18 + Math.random() * 0.2;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.07 * vol, t + 0.01);
    g.gain.setValueAtTime(0.07 * vol, t + dur);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.05);
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 1800;
    g.connect(f).connect(this.out());
    const base = 380 + Math.random() * 60;
    for (const m of [1, 1.26]) {
      const o = c.createOscillator();
      o.type = 'square';
      o.frequency.value = base * m;
      o.connect(g);
      o.start(t);
      o.stop(t + dur + 0.08);
    }
  }

  /** Phase 0c: one continuous siren voice per cruiser (wail, yelp, hi-lo), silent until set. */
  private startSirens(n: number) {
    const c = this.ctx!;
    const modes = [
      { centre: 950, depth: 380, rate: 0.19, wave: 'sine' as OscillatorType },
      { centre: 1050, depth: 300, rate: 2.7, wave: 'sine' as OscillatorType },
      { centre: 820, depth: 140, rate: 0.85, wave: 'square' as OscillatorType },
    ];
    for (let i = 0; i < n; i++) {
      const m = modes[i % modes.length];
      const o = c.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = m.centre;
      const lfo = c.createOscillator();
      lfo.type = m.wave;
      lfo.frequency.value = m.rate;
      const depth = c.createGain();
      depth.gain.value = m.depth;
      lfo.connect(depth).connect(o.frequency);
      const bp = c.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1100;
      bp.Q.value = 0.9;
      const g = c.createGain();
      g.gain.value = 0;
      const pan = c.createStereoPanner();
      o.connect(bp).connect(g).connect(pan).connect(this.buses.sfx);
      o.start();
      lfo.start();
      this.sirens.push(g);
      this.sirenPans.push(pan);
      this.sirenSynth.push(bp);
      this.sirenK.push(0.022);
    }
  }

  /** Siren levels 0..1 per cruiser (distance-based; 0 = not in the chase), and where each one is (panned like the rest of the mix). */
  setSirens(levels: number[], positions?: ({ x: number; z: number } | null)[]) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.sirens.forEach((g, i) => g.gain.setTargetAtTime(this.sirenK[i] * (levels[i] ?? 0), t, 0.4));
    if (positions) this.sirenPans.forEach((p, i) => {
      const at = positions[i];
      if (at) p.pan.setTargetAtTime(this.placeOf(at.x, at.z).pan, t, 0.15);
    });
  }

  /**
   * Phase 0c: a low, original news-theme bed on the music bus. 100 BPM: a pulsing
   * bass ostinato over i–VI–VII–V in D minor, a soft pad, a teletype tick, and a
   * low drum every four bars. Scheduled ahead in small batches.
   */
  private startBed() {
    const c = this.ctx!;
    const beat = 60 / 100;
    const eighth = beat / 2;
    const roots = [73.42, 58.27, 65.41, 55.0]; // D2, Bb1, C2, A1
    const thirds = [1.189, 1.26, 1.26, 1.26]; // minor third on i, major on VI/VII/V
    const bus = this.buses.music;
    bus.gain.value = 0.55;
    this.bed = { next: c.currentTime + 0.1, step: 0, timer: 0 };
    const layer = (this.rampLayer = c.createGain());
    layer.gain.value = this.gear === TUNING.tiers.length - 1 ? TUNING.rampageAudio.layer : 0;
    layer.connect(bus);
    const hat = (t: number, vol: number) => {
      const src = c.createBufferSource();
      src.buffer = this.noiseBuf;
      const hp = c.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 7000;
      const g = c.createGain();
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
      src.connect(hp).connect(g).connect(layer);
      src.start(t, Math.random() * 0.5, 0.06);
    };
    const into = (t: number, f0: number, f1: number, dur: number, vol: number, type: OscillatorType, cutoff: number) => {
      const o = c.createOscillator();
      o.type = type;
      o.frequency.setValueAtTime(f0, t);
      if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = cutoff;
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(lp).connect(g).connect(layer);
      o.start(t);
      o.stop(t + dur + 0.05);
    };
    const voice = (t: number, f: number, dur: number, vol: number, type: OscillatorType, cutoff: number) => {
      const o = c.createOscillator();
      o.type = type;
      o.frequency.value = f;
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = cutoff;
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + Math.min(0.02, dur / 4));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(lp).connect(g).connect(bus);
      o.start(t);
      o.stop(t + dur + 0.05);
    };
    const tick = () => {
      const b = this.bed!;
      if (c.state !== 'running') return;
      // The recorded theme is up: the synth bed (and its D-minor Rampage layer) stands down.
      if (this.theme) {
        b.next = c.currentTime + 0.1;
        return;
      }
      while (b.next < c.currentTime + 0.25) {
        const t = b.next;
        const step = b.step; // 8th notes, 32 per 4-bar phrase
        const bar = Math.floor(step / 8) % 4;
        const root = roots[bar];
        // Bass: driving 8ths, octave pop on the off-beat of beat 4.
        voice(t, step % 8 === 7 ? root * 2 : root, eighth * 0.9, step % 2 === 0 ? 0.16 : 0.1, 'sawtooth', 380);
        // Pad: one chord per bar.
        if (step % 8 === 0) for (const k of [2, 2 * thirds[bar], 3]) voice(t, root * k, beat * 4 * 0.98, 0.022, 'triangle', 1400);
        // Teletype tick on 8ths, accented on the beat.
        voice(t, 2400, 0.03, step % 2 === 0 ? 0.018 : 0.009, 'square', 6000);
        // Low drum at the top of each phrase and before the turnaround.
        if (step % 32 === 0 || step % 32 === 30) voice(t, 58, 0.5, 0.22, 'sine', 300);
        // Rampage layer (scheduled only while it's up or fading): kick on the beat, 16th hats, brass stabs on 1 and the and-of-2.
        if (this.gear === TUNING.tiers.length - 1 || layer.gain.value > 0.001) {
          if (step % 2 === 0) into(t, 140, 42, 0.18, 0.5, 'sine', 900);
          hat(t, step % 2 === 0 ? 0.05 : 0.03);
          hat(t + eighth / 2, 0.022);
          if (step % 8 === 0 || step % 8 === 3) for (const k of [4, 4 * thirds[bar], 6]) into(t, root * k, root * k, eighth * 0.85, 0.05, 'sawtooth', 1900);
        }
        b.step++;
        b.next += eighth;
      }
    };
    this.bed.timer = window.setInterval(tick, 60);
  }

  /** §25/§26 BREAKING stinger: a short brass-like stab on the music bus. */
  /**
   * Short cues for moments that were silent (2026-12-01, RC pass). `district`: a station stab under the district card;
   * `landmark`: a light two-note chime; `exitMissed`: a falling wah; `ram`: a tyre scrape as a cruiser swerves in.
   */
  sting(kind: 'district' | 'landmark' | 'exitMissed' | 'ram') {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    const m = lin(`sting.${kind}`); // the mix panel's trim (Stings)
    if (kind === 'district') {
      this.play('whoosh', 0.35 * m, 0.8, 0.02);
      for (const [i, f] of [392, 493.88, 587.33].entries()) this.tone(t + 0.08 + i * 0.07, 0.35, f, f, 0.045 * m, 'sawtooth');
      this.tone(t + 0.3, 0.6, 783.99, 783.99, 0.05 * m, 'triangle');
    } else if (kind === 'landmark') {
      this.tone(t, 0.25, 659.25, 659.25, 0.04 * m, 'triangle');
      this.tone(t + 0.12, 0.35, 987.77, 987.77, 0.04 * m, 'triangle');
    } else if (kind === 'exitMissed') {
      this.tone(t, 0.5, 330, 150, 0.07 * m, 'sawtooth');
      this.tone(t + 0.25, 0.6, 247, 110, 0.06 * m, 'sawtooth');
    } else if (!this.play('scrape', 0.5 * m, 1.35, 0.03)) this.tone(t, 0.3, 900, 600, 0.04 * m, 'sawtooth');
  }

  breaking() {
    if (!this.ready) return;
    this.duck(SPATIAL.duckDepth, SPATIAL.duckHold);
    const c = this.ctx!;
    const t = c.currentTime;
    for (const [f, d] of [[293.66, 0], [349.23, 0], [440, 0], [587.33, 0.0]] as const) {
      for (const det of [-6, 6]) {
        const o = c.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = f;
        o.detune.value = det;
        const lp = c.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(3200, t);
        lp.frequency.exponentialRampToValueAtTime(700, t + 0.5);
        const g = c.createGain();
        g.gain.setValueAtTime(0.0001, t + d);
        g.gain.exponentialRampToValueAtTime(0.035, t + d + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.6);
        o.connect(lp).connect(g).connect(this.buses.music);
        o.start(t + d);
        o.stop(t + d + 0.65);
      }
    }
    this.tone(t, 0.6, 70, 40, 0.5);
  }

  /** §19: a siren whoop announces each pursuer before it arrives. */
  whoop() {
    if (!this.ready) return;
    if (this.play('whoop', 0.5, 1, 0.03)) return;
    const t = this.ctx!.currentTime;
    this.tone(t, 0.5, 500, 1300, 0.07, 'sawtooth');
    this.tone(t + 0.5, 0.35, 1300, 600, 0.05, 'sawtooth');
  }

  /** §11 tells: engine rev (cruiser ram), tyre screech (roadblock), metallic rattle (spikes), brakes (rolling). */
  tell(kind: 'cruiser' | 'roadblock' | 'spike' | 'rolling' | 'chopper' | 'net' | 'carrier', pos?: { x: number; z: number }) {
    if (!this.ready) return;
    // Police Net: tyres and a siren chirp as they close; Car Carrier: a long horn and the load rattling loose.
    if (kind === 'net') {
      this.at(pos, () => this.tellAt('roadblock'));
      this.whoop();
      return;
    }
    if (kind === 'carrier') {
      this.at(pos, () => {
        if (this.play('tell-carrier', 1.1, 1, 0.02)) return;
        this.honkAt(0.9);
        this.tellAt('spike');
      });
      return;
    }
    this.at(pos, () => this.tellAt(kind));
  }
  private tellAt(kind: 'cruiser' | 'roadblock' | 'spike' | 'rolling' | 'chopper') {
    const t = this.ctx!.currentTime;
    switch (kind) {
      case 'cruiser':
        // Engine rev with a siren chirp over it.
        if (this.play('tell-cruiser', 0.55, 1, 0.02)) {
          this.play('tell-cruiser-siren', 0.4, 1, 0.02);
          break;
        }
        this.tone(t, 0.6, 70, 190, 0.18, 'sawtooth');
        this.noise(t, 0.6, 'lowpass', 300, 1, 0.15, 900);
        break;
      case 'roadblock':
        if (this.play('roadblock', 0.6)) break;
        this.noise(t, 1.2, 'bandpass', 2600, 6, 0.22, 1800);
        this.noise(t + 0.3, 1.0, 'bandpass', 3100, 7, 0.16, 2000);
        break;
      case 'spike':
        if (this.play('spike', 0.7)) break;
        for (let k = 0; k < 8; k++) this.noise(t + k * 0.09, 0.05, 'highpass', 4500, 2, 0.12);
        break;
      case 'rolling':
        if (this.play('tell-rolling', 0.9, 1, 0.02)) break;
        this.noise(t, 1.0, 'bandpass', 3400, 9, 0.12, 2400);
        break;
      case 'chopper':
        if (this.play('tell-chopper', 1.3, 1, 0.02)) break;
        // A second rotor comes in, its pitch rising as the cone sweeps (§11 "rotor pitch rises").
        for (let k = 0; k < 14; k++) this.noise(t + k * 0.1, 0.06, 'lowpass', 260 + k * 22, 1.5, 0.16 + k * 0.01);
        this.tone(t, 1.5, 48, 74, 0.08, 'sawtooth');
        break;
    }
  }

  /** Police chopper spotlight locks on: a hard electrical clunk. */
  spotlightLock() {
    if (!this.ready) return;
    if (this.play('spotlight-lock', 0.8, 1, 0.02)) return;
    const t = this.ctx!.currentTime;
    this.noise(t, 0.08, 'bandpass', 1800, 3, 0.35);
    this.tone(t, 0.25, 140, 120, 0.12, 'square');
  }

  /** End of the broadcast: a falling sting for busted, a rising one for the sign-off. */
  ending(cleared: boolean) {
    if (!this.ready) return;
    this.duck(SPATIAL.duckDepth, SPATIAL.duckHold * 1.4);
    const t = this.ctx!.currentTime;
    // Busted: "And We're Out of Time", once. Either ending fades the run theme out; it stays out until the next
    // broadcast restarts it. A clear's sign-off theme waits for the recap screen (signOff()).
    this.themeUp = false;
    if (this.theme) {
      const tg = this.theme.gain.gain;
      tg.cancelScheduledValues(t);
      tg.setTargetAtTime(0, t, 0.25);
    }
    const busted = this.music.get('busted');
    if (!cleared && busted) {
      const src = this.ctx!.createBufferSource();
      src.buffer = busted;
      const g = this.ctx!.createGain();
      g.gain.value = lin('music.busted');
      src.connect(g).connect(this.buses.music);
      src.start(t);
      this.song = { name: 'busted', src, gain: g };
      return;
    }
    const chord = cleared ? [293.66, 369.99, 440, 587.33] : [293.66, 349.23, 415.3, 220];
    chord.forEach((f, i) => this.tone(t + i * 0.12, 0.9, f, cleared ? f : f * 0.94, 0.05, 'sawtooth'));
    this.tone(t, 1.2, 60, 35, 0.6);
  }

  setRotor(level: number) {
    if (!this.rotor || !this.ctx) return;
    const t = this.ctx.currentTime;
    this.rotorLevel = level;
    if (this.rotor.sample) this.rotor.sample.gain.setTargetAtTime(this.rotorGain(level), t, 0.3);
    else this.rotor.gain.gain.setTargetAtTime(0.08 + level * 0.06, t, 0.3);
  }

  /** The rotor loop's gain at a level (0 at rest .. 1 at Rampage): between its two mix knobs. */
  private rotorGain(level: number): number {
    const k = Math.max(0, Math.min(1, level));
    return lin('amb.rotorRest') * (1 - k) + lin('amb.rotorRampage') * k;
  }

  /** The mix changed (the panel, an import, a reset): push every level that isn't re-read on its next play. */
  private applyMix() {
    if (!this.ctx) return;
    this.applyVolumes();
    this.sirenKnob.forEach((kn, i) => {
      if (kn) this.sirenK[i] = lin(kn);
    });
    if (this.rotor?.sample) this.rotor.sample.gain.setTargetAtTime(this.rotorGain(this.rotorLevel), this.ctx.currentTime, 0.1);
    if (this.theme && this.themeUp) this.theme.gain.gain.setTargetAtTime(lin('music.theme'), this.ctx.currentTime, 0.1);
    if (this.song) this.song.gain.gain.setTargetAtTime(lin(this.song.name === 'sign-off' ? 'music.signOff' : 'music.busted'), this.ctx.currentTime, 0.1);
    this.syncTitle();
  }

  /** Mix panel: play a sound the way the game plays it (the same call, so the same volume and trim). */
  preview(id: string) {
    if (!this.ready) return;
    switch (id) {
      case 'sting-district': return this.sting('district');
      case 'sting-landmark': return this.sting('landmark');
      case 'sting-exitMissed': return this.sting('exitMissed');
      case 'sting-ram': return this.sting('ram');
      case 'foot': return this.footfall(1);
      case 'smash-light': return this.smash('light');
      case 'smash-medium': return this.smash('medium');
      case 'smash-heavy': return this.smash('heavy');
      case 'bounce': return this.bounce();
      case 'scrape': return this.scrape();
      case 'whoosh': return this.whoosh();
      case 'land': return this.land();
      case 'cape': return this.capeWhip(1);
      case 'tierup': return this.tierUp(1);
      case 'tierdown': return this.tierDown();
      case 'chain-tick': return this.chainTick(1);
      case 'chain-bank': return this.chainEnd(3, false);
      case 'chain-drop': return this.chainEnd(3, true);
      case 'gear-tick': return this.gearTick(1);
      case 'rampage-on': return this.tierUp(TUNING.tiers.length - 1);
      case 'rampage-off': {
        // The loss path: the gear must read as Rampage for tierDown() to play it.
        const was = this.gear;
        this.gear = TUNING.tiers.length - 1;
        this.tierDown();
        this.gear = was;
        return;
      }
      case 'honk': return this.honk(1);
      case 'whoop': return this.whoop();
      case 'tell-cruiser': return this.tell('cruiser');
      case 'tell-rolling': return this.tell('rolling');
      case 'tell-chopper': return this.tell('chopper');
      case 'tell-carrier': return this.tell('carrier');
      case 'spotlight-lock': return this.spotlightLock();
      case 'roadblock': return this.tell('roadblock');
      case 'spike': return this.tell('spike');
    }
  }
}
