import { useSyncExternalStore } from 'react';
import { type Channel, VOICE } from '../shared/protocol';
import { Packer, unpack } from './adpcm';
import { play, speaker } from './fx';
import { Jitter, type Slot } from './jitter';
import micUrl from './mic.worklet.js?url&no-inline';
import { net } from './net';
import { store, tooOldToTalk } from './platform';
import { Resampler } from './resample';
import { speakUnder } from './voice';

/** Why this phone cannot talk. */
export type Trouble = 'blocked' | 'unasked' | 'missing' | 'busy' | 'never' | 'old';
/** Why someone stopped talking without letting go. */
export type Cut = 'tapped' | 'long' | 'taken' | 'ready';

export interface Talker {
  id: string;
  to: Channel;
}

export interface RadioState {
  /** Who I am talking to, from the moment I press the button. */
  to: Channel | null;
  /** The microphone is still opening, it is on, or it is on but there is no signal to send it with. */
  mine: 'opening' | 'on' | 'lost';
  /** Server time I have to stop at. */
  until: number;
  /** Everyone I can hear, or could with the radio on. */
  talkers: Talker[];
  /** Whether other people's voices come out of this phone. */
  on: boolean;
  /** Somebody is talking, but a browser that has just opened the page stays silent until it is touched. */
  asleep: boolean;
  /** One press to start and another to stop, for anyone who cannot hold a button down. */
  tap: boolean;
}

/** A tap this short was not meant as a word. */
const TAP = 250;
/** People let go on their last syllable. */
const TAIL = 180;
/** How long the microphone stays open after you stop, so that the next press is instant. */
const LINGER = 3000;
/** Frames kept for when the signal comes back: about a second. */
const KEEP = 6;
/** Someone whose sound stops coming without a word has lost their signal. */
const GONE = 5000;
/** Pauses are quieter than this, on the scale below. */
const QUIET = 0.2;

/** Loudness from 0 to 1, as it seems to the ear. */
const loudness = (sound: Float32Array, from = 0, to = sound.length) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += sound[i] * sound[i];
  const rms = Math.sqrt(sum / Math.max(1, to - from));
  return Math.max(0, Math.min(1, (20 * Math.log10(rms + 1e-6) + 52) / 40));
};

/** The microphone, open and handing over pieces of sound at the phone's own rate. */
interface Mic {
  track: MediaStreamTrack;
  rate: number;
  close: () => void;
}

/** Someone else's voice, on its way out of this phone. */
class Voice {
  readonly jitter = new Jitter();
  /** How loud, every 40 ms, with when it will be heard. For the meter. */
  levels: [at: number, level: number][] = [];
  private clock: AudioContext | null = null;
  private out: GainNode | null = null;
  private resampler: Resampler | null = null;
  private last = 0;
  /** Where the sound handed over so far ends. */
  private end = 0;

  begin() {
    this.jitter.begin();
    this.resampler = null;
  }

  /** How much is still waiting to be played, in seconds. */
  get left() {
    return this.clock ? Math.max(0, this.end - this.clock.currentTime) : 0;
  }

  /** With nowhere to play it, the meter still moves. */
  hear(sound: Float32Array, to: GainNode | null) {
    if (!sound.length) return;
    const ctx = (to?.context as AudioContext | undefined) ?? null;
    if (ctx !== this.clock) {
      this.begin();
      // The times on one clock mean nothing on another.
      this.jitter.end = this.end = 0;
      this.clock = ctx;
    }
    const now = ctx?.currentTime ?? performance.now() / 1000;
    const slot = this.jitter.next(now, sound.length / VOICE.rate, loudness(sound) < QUIET);
    if (!slot) return;
    const from = performance.now() + (slot.at - now) * 1000;
    const step = VOICE.rate / 25;
    for (let i = 0; i < sound.length; i += step) {
      this.levels.push([from + (i / VOICE.rate) * 1000, loudness(sound, i, Math.min(sound.length, i + step))]);
    }
    this.levels.splice(0, this.levels.length - 50);
    if (ctx) this.play(ctx, to!, sound, slot);
  }

  private play(ctx: AudioContext, to: GainNode, sound: Float32Array, slot: Slot) {
    if (this.out?.context !== ctx) {
      this.out = ctx.createGain();
      this.out.connect(to);
    }
    if (!this.resampler || slot.at > this.end + 0.01) {
      this.resampler = new Resampler(VOICE.rate, ctx.sampleRate);
      this.last = 0;
      this.end = Math.round(slot.at * ctx.sampleRate) / ctx.sampleRate;
    }
    // Ease in from wherever the last frame ended, so that a gap or a missing frame does not click.
    if (slot.fresh) for (let i = 0; i < Math.min(96, sound.length); i++) sound[i] = this.last + (sound[i] - this.last) * (i / 96);
    this.last = sound[sound.length - 1];
    const samples = this.resampler.push(sound);
    if (!samples.length) return;
    const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
    buffer.copyToChannel(samples, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.out);
    source.start(this.end);
    // Fade out at the end of every frame, and take it back when the next one arrives in time.
    const { gain } = this.out;
    gain.cancelScheduledValues(Math.max(0, this.end - 0.006));
    gain.setValueAtTime(1, this.end);
    this.end += buffer.duration;
    gain.setValueAtTime(1, this.end - 0.005);
    gain.linearRampToValueAtTime(0, this.end);
  }
}

class Radio {
  private snap: RadioState = {
    to: null, mine: 'opening', until: 0, talkers: [], asleep: false, on: store.get('radio', true), tap: store.get('tap', false),
  };
  private subs = new Set<() => void>();
  /** Set by the screen, to put these into words. */
  onTrouble: (why: Trouble) => void = () => {};
  onCut: (why: Cut) => void = () => {};

  // My own voice.
  private mic: Mic | null = null;
  private opening: Promise<Mic> | null = null;
  private go = 0;
  private pressedAt = 0;
  private told = false;
  private timer = 0;
  private linger = 0;
  private packer = new Packer();
  private down: Resampler | null = null;
  private frame = new Float32Array(VOICE.frame);
  private filled = 0;
  private waiting: Uint8Array<ArrayBuffer>[] = [];
  private level = 0;
  private unexplained = 0;

  // Everyone else's, by the number their sound comes with.
  private live = new Map<number, Talker & { voice: Voice; gone: number }>();
  private voices = new Map<string, Voice>();
  private bus: GainNode | null = null;

  constructor() {
    net.onTalk = (m) => (m.on ? this.hello(m.n, m.id, m.to) : this.goodbye(m.id));
    net.onVoice = (n, frame) => this.hear(n, frame);
    net.subscribe(() => this.follow());
    net.onError(() => clearTimeout(this.unexplained));
    net.onEvent((e) => e.kind === 'floor' && clearTimeout(this.unexplained));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.stop();
      // An iPhone puts all sound to sleep during a call.
      else void speaker()?.resume().catch(() => {});
    });
    window.addEventListener('pagehide', () => this.stop());
  }

  get = () => this.snap;
  subscribe = (fn: () => void) => {
    this.subs.add(fn);
    return () => void this.subs.delete(fn);
  };
  private update(patch: Partial<RadioState>) {
    this.snap = { ...this.snap, ...patch };
    speakUnder(!!this.snap.to || (this.snap.on && this.snap.talkers.length > 0));
    this.setVolume();
    this.subs.forEach((fn) => fn());
  }

  /** How loud someone is at this moment, from 0 to 1. Null is me. */
  loudness(id: string | null): number {
    if (id === null) return this.snap.to && this.snap.mine === 'on' ? this.level : 0;
    const now = performance.now();
    return this.voices.get(id)?.levels.findLast(([at]) => at <= now && at > now - 80)?.[1] ?? 0;
  }

  setOn(on: boolean) {
    store.set('radio', on);
    this.update({ on });
  }

  setTap(tap: boolean) {
    store.set('tap', tap);
    this.update({ tap });
  }

  // ---- talking -----------------------------------------------------------------

  /** Whether there is any point in offering a button. */
  readonly able = !!navigator.mediaDevices?.getUserMedia && typeof AudioWorkletNode !== 'undefined';

  press(to: Channel) {
    // Pressed again before the last word was out: carry on.
    if (this.snap.to === to) return clearTimeout(this.timer);
    if (this.snap.to) this.stop();
    if (tooOldToTalk) return this.onTrouble('old');
    if (!this.able) return this.onTrouble('never');
    const go = ++this.go;
    this.pressedAt = Date.now();
    this.told = false;
    this.filled = 0;
    this.waiting = [];
    this.packer = new Packer();
    this.down = null;
    clearTimeout(this.linger);
    this.update({ to, mine: this.mic ? (net.get().link === 'open' ? 'on' : 'lost') : 'opening', until: net.now() + VOICE.longest });
    this.open().then(
      () => {
        if (this.go === go && this.snap.to) {
          play('tap');
          this.follow();
          return;
        }
        if (this.snap.to) return;
        if (document.visibilityState === 'hidden') return this.shut();
        // If it took a while then the phone asked first, and answering it meant letting go.
        this.onCut(Date.now() - this.pressedAt > 700 ? 'ready' : 'tapped');
        this.shutSoon();
      },
      async (e: DOMException) => {
        if (this.go !== go) return;
        this.end();
        this.onTrouble(await reason(e));
      },
    );
  }

  /** Let go of the button. */
  release() {
    if (!this.snap.to) return;
    clearTimeout(this.timer);
    if (this.snap.mine === 'opening') return this.end();
    if (Date.now() - this.pressedAt < TAP && !this.told) {
      this.end();
      return this.onCut('tapped');
    }
    this.timer = window.setTimeout(() => this.end(), TAIL);
  }

  /** Stop at once, and let nobody hear another word. */
  stop() {
    if (this.snap.to) this.end();
    clearTimeout(this.linger);
    this.shut();
  }

  private end() {
    clearTimeout(this.timer);
    const { to } = this.snap;
    this.go++;
    if (!to) return;
    if (this.told) {
      if (this.filled > 1) this.send(this.packer.pack(this.frame.subarray(0, this.filled - 1 + (this.filled % 2))));
      net.send({ t: 'talk', to, on: false });
    }
    this.told = false;
    this.filled = 0;
    this.waiting = [];
    this.level = 0;
    this.update({ to: null });
    this.shutSoon();
  }

  private shutSoon() {
    clearTimeout(this.linger);
    this.linger = window.setTimeout(() => this.shut(), LINGER);
  }

  private shut() {
    this.mic?.close();
    this.mic = null;
  }

  private open(): Promise<Mic> {
    if (this.mic?.track.readyState === 'live') return Promise.resolve(this.mic);
    this.shut();
    this.opening ??= openMic((sound, rate) => this.take(sound, rate), () => this.unplugged())
      .then((mic) => (this.mic = mic))
      .finally(() => (this.opening = null));
    return this.opening;
  }

  /** Headphones pulled out, or a phone call took the microphone. */
  private unplugged() {
    this.shut();
    const { to } = this.snap;
    if (!to) return;
    const go = this.go;
    // There may be another one, such as the phone's own.
    this.open().then(() => !this.snap.to && this.shutSoon(), () => {
      if (this.go !== go) return;
      this.end();
      this.onTrouble('busy');
    });
  }

  /** One piece of sound from the microphone. */
  private take(sound: Float32Array, rate: number) {
    if (!this.snap.to) return;
    this.level = Math.max(loudness(sound), this.level * 0.75);
    if (this.down?.from !== rate) this.down = new Resampler(rate, VOICE.rate);
    for (const sample of this.down.push(sound)) {
      this.frame[this.filled++] = sample;
      if (this.filled < VOICE.frame) continue;
      this.waiting.push(this.packer.pack(this.frame));
      this.filled = 0;
    }
    // Hold on for a moment, in case this is only a tap.
    if (this.waiting.length && Date.now() - this.pressedAt >= TAP) this.pass();
    if (net.now() > this.snap.until) {
      this.end();
      this.onCut('long');
    }
  }

  private pass() {
    const { to } = this.snap;
    if (net.get().link !== 'open') this.waiting = this.waiting.slice(-KEEP);
    else {
      if (!this.told) this.told = net.send({ t: 'talk', to: to!, on: true });
      if (this.told) for (const frame of this.waiting.splice(0)) this.send(frame);
    }
  }

  private send(frame: Uint8Array<ArrayBuffer>) {
    net.sendVoice(frame);
  }

  /** Keeps up with the signal, and with leaving the game. */
  private follow() {
    const { link, state } = net.get();
    if (link !== 'open') {
      // The server forgets who was talking when the line drops, and so must we.
      this.told = false;
      for (const n of [...this.live.keys()]) this.drop(n);
    }
    if (!state && this.snap.to) this.stop();
    if (this.snap.to && this.mic) {
      const mine = link === 'open' ? 'on' : 'lost';
      if (mine !== this.snap.mine) this.update({ mine });
    }
  }

  // ---- hearing -----------------------------------------------------------------

  /** Where voices come out just now, if they can. */
  private get mouth(): GainNode | null {
    const ctx = speaker();
    if (!this.snap.on || ctx?.state !== 'running') return null;
    if (this.bus?.context !== ctx) {
      this.bus = ctx.createGain();
      // Several people at once must not turn into a crackle.
      const limit = ctx.createDynamicsCompressor();
      limit.threshold.value = -14;
      limit.knee.value = 8;
      limit.ratio.value = 12;
      limit.attack.value = 0.003;
      limit.release.value = 0.15;
      this.bus.connect(limit).connect(ctx.destination);
      this.setVolume();
    }
    return this.bus;
  }

  private setVolume() {
    // Low while I talk, or their voices would go back into my microphone.
    // Off means silent at once, even halfway through a word.
    this.bus?.gain.setTargetAtTime(!this.snap.on ? 0 : this.snap.to ? 0.2 : 1, this.bus.context.currentTime, 0.01);
  }

  private hello(n: number, id: string, to: Channel) {
    if (id === net.get().state?.you.id) return;
    for (const [old, from] of [...this.live]) if (old === n || from.id === id) this.drop(old);
    let voice = this.voices.get(id);
    if (!voice) this.voices.set(id, (voice = new Voice()));
    voice.begin();
    this.live.set(n, { id, to, voice, gone: 0 });
    this.expect(n);
    this.click(to === 'all' ? 'all' : 'start');
    this.show();
  }

  private hear(n: number, frame: Uint8Array) {
    const from = this.live.get(n);
    if (!from) return;
    this.expect(n);
    from.voice.hear(unpack(frame), this.mouth);
    if (this.snap.asleep !== this.asleep) this.show();
  }

  /** By who it is, because the number means nothing when it is my own press being refused. */
  private goodbye(id: string) {
    if (id === net.get().state?.you.id) return this.cutOff();
    const [n, from] = [...this.live].find(([, t]) => t.id === id) ?? [];
    if (n === undefined || !from) return;
    // Their last words are still waiting to be played.
    clearTimeout(from.gone);
    const { left } = from.voice;
    if (left) this.click('stop', left);
    from.gone = window.setTimeout(() => this.drop(n), left * 1000);
  }

  /** The server turned me down or stopped me, whether or not my finger is still on the button. */
  private cutOff() {
    // About something I have already stopped saying.
    if (!this.told) return;
    this.told = false;
    this.stop();
    // Usually the reason comes right behind it, in better words than these.
    this.unexplained = window.setTimeout(() => this.onCut('taken'), 400);
  }

  /** Give up on someone who goes quiet without saying so. */
  private expect(n: number) {
    const from = this.live.get(n)!;
    clearTimeout(from.gone);
    from.gone = window.setTimeout(() => this.drop(n), GONE);
  }

  private drop(n: number) {
    const from = this.live.get(n);
    if (!from) return;
    clearTimeout(from.gone);
    this.live.delete(n);
    this.show();
  }

  private get asleep() {
    return this.live.size > 0 && speaker()?.state !== 'running';
  }

  private show() {
    this.update({ asleep: this.asleep, talkers: [...this.live.values()].map(({ id, to }) => ({ id, to })) });
  }

  /** The little burst of noise that says a radio has opened or closed. Everyone's has a note in it, to tell them apart. */
  private click(kind: 'start' | 'stop' | 'all', wait = 0) {
    const { mouth } = this;
    if (!mouth) return;
    const ctx = mouth.context;
    const at = ctx.currentTime + wait;
    const length = kind === 'stop' ? 0.07 : 0.035;
    const noise = ctx.createBuffer(1, Math.ceil(length * ctx.sampleRate), ctx.sampleRate);
    const samples = noise.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() * 2 - 1) * (1 - i / samples.length) ** 2;
    const source = ctx.createBufferSource();
    source.buffer = noise;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 1900;
    const gain = ctx.createGain();
    gain.gain.value = 0.16;
    source.connect(band).connect(gain).connect(mouth);
    source.start(at);
    if (kind !== 'all') return;
    const note = ctx.createOscillator();
    const soft = ctx.createGain();
    note.frequency.setValueAtTime(660, at);
    note.frequency.setValueAtTime(880, at + 0.07);
    soft.gain.setValueAtTime(0.09, at);
    soft.gain.exponentialRampToValueAtTime(0.001, at + 0.17);
    note.connect(soft).connect(mouth);
    note.start(at);
    note.stop(at + 0.18);
  }
}

async function openMic(onSound: (sound: Float32Array, rate: number) => void, onLost: () => void): Promise<Mic> {
  const ctx = speaker();
  if (!ctx) throw new DOMException('', 'NotSupportedError');
  const [stream] = await Promise.all([
    navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    }),
    loadWorklet(ctx),
  ]);
  const [track] = stream.getAudioTracks();
  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'mic', { channelCount: 1, channelCountMode: 'explicit' });
  node.port.onmessage = (e) => onSound(e.data as Float32Array, ctx.sampleRate);
  // It plays nothing, but sound only flows towards the speaker.
  source.connect(node).connect(ctx.destination);
  void ctx.resume();
  track.onended = onLost;
  // A phone call mutes it. A moment's silence is no reason to stop.
  track.onmute = () => setTimeout(() => track.muted && track.readyState === 'live' && onLost(), 600);
  return {
    track,
    rate: ctx.sampleRate,
    close: () => {
      track.onended = track.onmute = node.port.onmessage = null;
      node.port.postMessage('close');
      source.disconnect();
      node.disconnect();
      for (const t of stream.getTracks()) t.stop();
    },
  };
}

const loaded = new WeakMap<AudioContext, Promise<void>>();
function loadWorklet(ctx: AudioContext) {
  let load = loaded.get(ctx);
  if (!load) {
    load = ctx.audioWorklet.addModule(micUrl);
    loaded.set(ctx, load);
    // No signal just then. Let the next press try again.
    load.catch(() => loaded.delete(ctx));
  }
  return load;
}

async function reason(e: DOMException): Promise<Trouble> {
  if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') return 'missing';
  if (e.name === 'NotAllowedError' || e.name === 'SecurityError') {
    const asked = await navigator.permissions?.query({ name: 'microphone' as PermissionName }).catch(() => null);
    return asked?.state === 'prompt' ? 'unasked' : 'blocked';
  }
  return e.name === 'NotSupportedError' ? 'never' : 'busy';
}

export const radio = new Radio();
export const useRadio = () => useSyncExternalStore(radio.subscribe, radio.get);
