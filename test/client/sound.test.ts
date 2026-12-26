import { describe, expect, it } from 'vitest';
import { Packer, unpack } from '../../src/client/adpcm';
import { Jitter } from '../../src/client/jitter';
import { Resampler } from '../../src/client/resample';
import { VOICE } from '../../src/shared/protocol';

const tone = (hz: number, rate: number, seconds: number, loud = 0.5) =>
  Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => loud * Math.sin((2 * Math.PI * hz * i) / rate));
const rms = (x: Float32Array) => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length);
const minus = (a: Float32Array, b: Float32Array) => a.map((v, i) => v - b[i]);
const inDb = (ratio: number) => 20 * Math.log10(ratio);
const join = (pieces: Float32Array[]) => Float32Array.from(pieces.flatMap((p) => [...p]));
/** Packs a whole sound the way the radio does, and unpacks it as the other phone would. */
function across(sound: Float32Array) {
  const packer = new Packer();
  const frames: Uint8Array[] = [];
  for (let i = 0; i + VOICE.frame <= sound.length; i += VOICE.frame) frames.push(packer.pack(sound.subarray(i, i + VOICE.frame)));
  return { frames, heard: join(frames.map(unpack)) };
}

describe('packing', () => {
  it('makes frames of the agreed size and shape', () => {
    const sound = tone(300, VOICE.rate, 0.16);
    const frame = new Packer().pack(sound);
    expect(frame.length).toBe(4 + 1280);
    expect(frame.length).toBeLessThanOrEqual(VOICE.maxBytes);
    expect(new DataView(frame.buffer).getInt16(0, true)).toBe(Math.round(sound[0] * 32767));
    expect(frame[2]).toBe(0);
    expect(frame[3]).toBe(0);
    expect(unpack(frame).length).toBe(VOICE.frame);
  });

  it('puts the first code in the low half of its byte', () => {
    // From a step of 7, a leap up is code 7, and a leap back down is code 15.
    const frame = new Packer().pack(Float32Array.of(0, 0.9, -0.9));
    expect(frame[4]).toBe(0xf7);
  });

  it('sounds like what went in', () => {
    for (const hz of [150, 440, 1000, 2500]) {
      const sound = tone(hz, VOICE.rate, 0.64);
      const { heard } = across(sound);
      // The first few samples are spent finding the right step.
      const error = minus(heard, sound).subarray(200);
      expect(inDb(rms(sound) / rms(error)), `${hz} Hz`).toBeGreaterThan(18);
    }
  });

  it('leaves no seam between frames', () => {
    const sound = tone(440, VOICE.rate, 0.64);
    const error = minus(across(sound).heard, sound);
    const worst = (from: number, to: number) => Math.max(...error.subarray(from, to).map(Math.abs));
    for (let seam = VOICE.frame; seam < sound.length; seam += VOICE.frame) {
      expect(worst(seam - 20, seam + 60)).toBeLessThanOrEqual(worst(seam - 1200, seam - 100) * 1.5);
    }
  });

  it('starts each frame afresh, so a lost one spoils nothing after it', () => {
    const { frames, heard } = across(tone(440, VOICE.rate, 0.64));
    expect(unpack(frames[2])).toEqual(heard.subarray(2 * VOICE.frame, 3 * VOICE.frame));
  });

  it('clips what is too loud, and never wraps round', () => {
    const heard = unpack(new Packer().pack(tone(200, VOICE.rate, 0.16, 4)));
    expect(Math.max(...heard)).toBeGreaterThan(0.9);
    expect(Math.max(...heard)).toBeLessThanOrEqual(1);
    expect(Math.min(...heard)).toBeGreaterThanOrEqual(-1);
    // Around the top of a wave it stays at the top.
    const top = Math.round(VOICE.rate / 200 / 4) + VOICE.rate / 200;
    expect(Math.min(...heard.subarray(top - 6, top + 6))).toBeGreaterThan(0.8);
  });

  it('packs the short frame at the end of a talk', () => {
    const packer = new Packer();
    for (const n of [1, 3, 801]) expect(unpack(packer.pack(tone(300, VOICE.rate, 0.16).subarray(0, n))).length).toBe(n);
  });

  it('gets through nonsense without falling over', () => {
    expect(unpack(new Uint8Array(0)).length).toBe(0);
    expect(unpack(new Uint8Array(3)).length).toBe(0);
    const junk = Uint8Array.from({ length: VOICE.maxBytes }, (_, i) => (i * 131 + 97) & 255);
    const heard = unpack(junk);
    expect(heard.length).toBe(VOICE.frame);
    expect(heard.every((v) => Number.isFinite(v) && Math.abs(v) <= 1)).toBe(true);
  });
});

describe('changing the sample rate', () => {
  const through = (sound: Float32Array, from: number, to: number, piece = 1024) => {
    const r = new Resampler(from, to);
    const out: Float32Array[] = [];
    for (let i = 0; i < sound.length; i += piece) out.push(r.push(sound.subarray(i, i + piece)));
    return join([...out, r.flush()]);
  };

  it.each([[48_000, 16_000], [44_100, 16_000], [16_000, 48_000], [16_000, 44_100], [16_000, 16_000], [8000, 16_000]])('keeps a voice as it was from %i to %i', (from, to) => {
    const out = through(tone(1000, from, 0.5), from, to);
    expect(out.length).toBe(Math.round(to * 0.5));
    const want = tone(1000, to, 0.5);
    const edge = Math.round(to * 0.01);
    const error = minus(out, want).subarray(edge, -edge);
    expect(inDb(rms(want) / rms(error))).toBeGreaterThan(50);
  });

  it('gives the same sound however it is cut up', () => {
    const sound = tone(700, 44_100, 0.3);
    const whole = through(sound, 44_100, 16_000, sound.length);
    for (const piece of [1, 128, 1000]) expect(through(sound, 44_100, 16_000, piece)).toEqual(whole);
  });

  it.each([48_000, 44_100])('filters out what 16 kHz cannot hold, from %i', (from) => {
    for (const hz of [9500, 12_000, 15_000]) {
      const out = through(tone(hz, from, 0.3), from, 16_000).subarray(200, -200);
      expect(inDb(rms(out) / rms(tone(hz, from, 0.3))), `${hz} Hz`).toBeLessThan(-50);
    }
    // But leaves everything that makes speech clear.
    expect(inDb(rms(through(tone(5500, from, 0.3), from, 16_000).subarray(200, -200)) / rms(tone(5500, from, 0.3)))).toBeGreaterThan(-1);
  });
});

describe('the jitter buffer', () => {
  const FRAME = 0.16;
  /** Plays frames that arrive at the given times. */
  const run = (arrivals: number[], quiet: (i: number) => boolean = () => false) => {
    const jitter = new Jitter();
    jitter.begin();
    return { jitter, slots: arrivals.map((at, i) => jitter.next(at, FRAME, quiet(i))) };
  };
  const steady = (n: number, from = 0) => Array.from({ length: n }, (_, i) => from + i * FRAME);

  it('starts 200 ms behind and then runs on without a gap', () => {
    const { slots } = run(steady(10, 5));
    expect(slots.map((s) => s!.at)).toEqual(steady(10, 5.2).map((v) => expect.closeTo(v, 6)));
    expect(slots.map((s) => s!.fresh)).toEqual([true, ...Array(9).fill(false)]);
  });

  it('does not notice frames that come unevenly', () => {
    const shaky = steady(20, 1).map((at, i) => at + [0, 0.12, 0.05, 0.17][i % 4]);
    const { slots } = run(shaky);
    slots.forEach((s, i) => expect(s!.at).toBeCloseTo(1.2 + i * FRAME, 6));
  });

  it('starts again after running dry, with more in hand', () => {
    const { jitter, slots } = run([0, FRAME, 1.0]);
    expect(slots[2]!.fresh).toBe(true);
    expect(slots[2]!.at - 1.0).toBeGreaterThan(0.3);
    expect(jitter.lead).toBeLessThanOrEqual(0.6);
  });

  it('never falls further and further behind, however bad the signal', () => {
    // Nothing for a second and a half, then all of it at once, over and over.
    const arrivals = steady(300).map((at) => Math.ceil(at / 1.5) * 1.5);
    const { slots } = run(arrivals);
    const late = slots.map((s, i) => (s ? s.at - arrivals[i] : 0));
    expect(Math.max(...late)).toBeLessThan(0.6 + 0.8 + FRAME);
    // And it plays them in order, never two at once.
    const played = slots.filter((s) => s !== null).map((s) => s.at);
    for (let i = 1; i < played.length; i++) expect(played[i]).toBeGreaterThanOrEqual(played[i - 1] + FRAME - 1e-9);
  });

  it('catches up in the pauses, without losing a word', () => {
    // A stall of 0.6 s, then speech with a pause in it.
    const arrivals = steady(30).map((at, i) => (i > 2 && at < 1.1 ? 1.1 : at));
    const pause = (i: number) => i >= 12 && i < 18;
    const { slots } = run(arrivals, pause);
    slots.forEach((s, i) => s === null && expect(pause(i), `frame ${i}`).toBe(true));
    expect(slots[29]!.at - arrivals[29]).toBeLessThan(slots[11]!.at - arrivals[11]);
    // Whatever follows a missing frame has to be eased in.
    expect(slots[slots.findLastIndex((s) => s === null) + 1]!.fresh).toBe(true);
  });

  it('keeps less in hand again once the signal is good, and never talks over their last words', () => {
    const { jitter } = run([0, 1, 2, 3]);
    const bad = jitter.lead;
    for (let talk = 0, at = 10; talk < 12; talk++, at += 10) {
      jitter.begin();
      for (const t of steady(5, at)) jitter.next(t, FRAME, false);
    }
    expect(bad).toBeGreaterThan(0.4);
    expect(jitter.lead).toBeCloseTo(0.2);
    const { end } = jitter;
    jitter.begin();
    expect(jitter.next(end - 0.5, FRAME, false)!.at).toBeCloseTo(end);
  });
});
