import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Packer } from '../../src/client/adpcm';
import type { ServerMsg } from '../../src/shared/protocol';

type Talk = Extract<ServerMsg, { t: 'talk' }>;

/** A phone's microphone and speaker, as far as the radio can tell. */
let ports: { onmessage: ((e: { data: Float32Array }) => void) | null }[] = [];
let tracks: { stopped: boolean; readyState: string; onended: (() => void) | null }[] = [];
let starts: number[] = [];
let refuse: string | null = null;
let page: Record<string, (() => void)[]> = {};
const param = () => ({ value: 1, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() });
class Context {
  state = 'running';
  sampleRate = 48_000;
  destination = {};
  audioWorklet = { addModule: async () => {} };
  get currentTime() {
    return Date.now() / 1000;
  }
  private node = (more = {}) => {
    const node = { context: this, gain: param(), frequency: param(), disconnect() {}, start: (at: number) => void starts.push(at), stop() {}, ...more } as Record<string, unknown>;
    node.connect = (to: unknown) => to;
    return node;
  };
  resume = async () => {};
  createGain = () => this.node();
  createDynamicsCompressor = () => this.node({ threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() });
  createBiquadFilter = () => this.node();
  createOscillator = () => this.node();
  createBufferSource = () => this.node();
  createMediaStreamSource = () => this.node();
  createBuffer = (_: number, length: number, rate: number) => ({ duration: length / rate, copyToChannel() {}, getChannelData: () => new Float32Array(length) });
}
let ctx: Context;

/** The connection to the game, and what the radio sent down it. */
const line = {
  link: 'open' as string,
  sent: [] as unknown[],
  frames: 0,
  subs: new Set<() => void>(),
  errors: new Set<(msg: string) => void>(),
};
const net = {
  onTalk: (_: Talk) => {},
  onVoice: (_: number, __: Uint8Array) => {},
  get: () => ({ link: line.link, state: { you: { id: 'me' } } }),
  now: () => Date.now(),
  subscribe: (fn: () => void) => void line.subs.add(fn),
  onError: (fn: (msg: string) => void) => void line.errors.add(fn),
  onEvent: () => {},
  send: (m: unknown) => line.link === 'open' && !!line.sent.push(m),
  sendVoice: () => void line.frames++,
};

vi.mock('../../src/client/net', () => ({ net }));
vi.mock('../../src/client/fx', () => ({ play() {}, speaker: () => ctx }));
vi.mock('../../src/client/voice', () => ({ speakUnder() {} }));
const app = vi.hoisted(() => ({ old: false }));
vi.mock('../../src/client/platform', () => ({ store: { get: (_: string, d: unknown) => d, set() {} }, get tooOldToTalk() { return app.old; } }));
vi.mock('react', () => ({}));

/** The microphone hears someone for a while. Pieces of 1024 samples come every 21 ms. */
async function speak(ms: number) {
  for (let t = 0; t < ms; t += 64 / 3) {
    await vi.advanceTimersByTimeAsync(64 / 3);
    ports.at(-1)?.onmessage?.({ data: Float32Array.from({ length: 1024 }, (_, i) => 0.3 * Math.sin(i / 8)) });
  }
}
const signal = (link: string) => {
  line.link = link;
  line.subs.forEach((fn) => fn());
};
const frame = () => new Packer().pack(new Float32Array(2560).fill(0.2));
const told = () => line.sent.map((m) => (m as { on: boolean }).on);

async function start() {
  const { radio } = await import('../../src/client/radio');
  const cuts: string[] = [];
  const troubles: string[] = [];
  radio.onCut = (why) => void cuts.push(why);
  radio.onTrouble = (why) => void troubles.push(why);
  return { radio, cuts, troubles };
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ now: 1_000_000 });
  ctx = new Context();
  [ports, tracks, starts, refuse, page] = [[], [], [], null, {}];
  Object.assign(line, { link: 'open', sent: [], frames: 0, subs: new Set(), errors: new Set() });
  const listen = { addEventListener: (type: string, fn: () => void) => void (page[type] ??= []).push(fn) };
  vi.stubGlobal('window', { ...listen, setTimeout, clearTimeout });
  vi.stubGlobal('document', { ...listen, visibilityState: 'visible' });
  vi.stubGlobal('performance', { now: () => Date.now() });
  vi.stubGlobal('AudioWorkletNode', class {
    port = { onmessage: null, postMessage() {} };
    constructor() {
      ports.push(this.port);
    }
    connect = (to: unknown) => to;
    disconnect() {}
  });
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: async () => {
        await new Promise((done) => setTimeout(done, 120));
        if (refuse) throw new DOMException('', refuse);
        const track = { stopped: false, readyState: 'live', muted: false, onended: null, stop: () => void (track.stopped = true) };
        tracks.push(track);
        return { getAudioTracks: () => [track], getTracks: () => [track] };
      },
    },
    permissions: { query: async () => ({ state: 'denied' }) },
  });
});

describe('talking', () => {
  it('sends every word from the moment the microphone opens, and closes it a little after', async () => {
    const { radio } = await start();
    radio.press('team');
    expect(radio.get()).toMatchObject({ to: 'team', mine: 'opening' });
    await vi.advanceTimersByTimeAsync(120);
    expect(radio.get().mine).toBe('on');
    await speak(960);
    radio.release();
    await speak(200);
    expect(line.sent).toEqual([{ t: 'talk', to: 'team', on: true }, { t: 'talk', to: 'team', on: false }]);
    // 960 ms, and the last syllable.
    expect(line.frames).toBe(8);
    expect(radio.get().to).toBeNull();
    expect(tracks[0].stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(tracks[0].stopped).toBe(true);
  });

  it('uses the same microphone for the next press, if it comes soon', async () => {
    const { radio } = await start();
    radio.press('team');
    await speak(800);
    radio.release();
    await speak(1000);
    radio.press('team');
    expect(radio.get().mine).toBe('on');
    await speak(3500);
    expect(tracks).toHaveLength(1);
    expect(tracks[0].stopped).toBe(false);
  });

  it('carries on when pressed twice quickly', async () => {
    const { radio } = await start();
    radio.press('team');
    await speak(800);
    radio.release();
    await speak(100);
    radio.press('team');
    await speak(800);
    expect(told()).toEqual([true]);
    expect(radio.get().to).toBe('team');
  });

  it('tells nobody about a tap', async () => {
    const { radio, cuts } = await start();
    radio.press('team');
    await speak(140);
    radio.release();
    await speak(500);
    expect(line.sent).toEqual([]);
    expect(line.frames).toBe(0);
    expect(cuts).toEqual(['tapped']);
  });

  it('stops at once when the page is hidden, with the microphone off', async () => {
    const { radio } = await start();
    radio.press('all');
    await speak(800);
    (document as { visibilityState: string }).visibilityState = 'hidden';
    page.visibilitychange.forEach((fn) => fn());
    expect(told()).toEqual([true, false]);
    expect(tracks[0].stopped).toBe(true);
    expect(radio.get().to).toBeNull();
  });

  it('does not leave the microphone on if the page is hidden while it opens', async () => {
    const { radio } = await start();
    radio.press('team');
    (document as { visibilityState: string }).visibilityState = 'hidden';
    page.visibilitychange.forEach((fn) => fn());
    await vi.advanceTimersByTimeAsync(500);
    expect(tracks[0].stopped).toBe(true);
  });

  it('picks up again after the signal drops, with the last second of what was said', async () => {
    const { radio } = await start();
    radio.press('team');
    await speak(800);
    const before = line.frames;
    signal('lost');
    expect(radio.get().mine).toBe('lost');
    await speak(3000);
    expect(line.frames).toBe(before);
    signal('open');
    await speak(200);
    expect(told()).toEqual([true, true]);
    expect(radio.get().mine).toBe('on');
    expect(line.frames - before).toBeGreaterThanOrEqual(6);
    expect(line.frames - before).toBeLessThanOrEqual(8);
  });

  it('moves to another microphone when headphones are pulled out', async () => {
    const { radio } = await start();
    radio.press('team');
    await speak(800);
    tracks[0].readyState = 'ended';
    tracks[0].onended!();
    await speak(800);
    expect(tracks).toHaveLength(2);
    expect(radio.get().to).toBe('team');
    expect(told()).toEqual([true]);
  });

  it('stops after a minute', async () => {
    const { radio, cuts } = await start();
    radio.press('team');
    await speak(61_000);
    expect(told()).toEqual([true, false]);
    expect(cuts).toEqual(['long']);
  });

  it('asks for the new app where the old one has no way to use a microphone', async () => {
    app.old = true;
    const { radio, troubles } = await start();
    radio.press('team');
    await vi.advanceTimersByTimeAsync(500);
    expect(troubles).toEqual(['old']);
    expect(tracks).toEqual([]);
    expect(radio.get().to).toBeNull();
    app.old = false;
  });

  it('says why when the microphone is refused, and can be pressed again', async () => {
    const { radio, troubles } = await start();
    refuse = 'NotAllowedError';
    radio.press('team');
    await vi.advanceTimersByTimeAsync(200);
    expect(troubles).toEqual(['blocked']);
    expect(radio.get().to).toBeNull();
    refuse = null;
    radio.press('team');
    await speak(600);
    expect(told()).toEqual([true]);
  });
});

describe('being turned down or cut off by the server', () => {
  it('stops sending and turns the microphone off, with the finger still down, and can be pressed again', async () => {
    const { radio, cuts } = await start();
    radio.press('team');
    await speak(800);
    net.onTalk({ t: 'talk', id: 'me', n: 3, to: 'team', on: false });
    expect(radio.get().to).toBeNull();
    expect(tracks[0].stopped).toBe(true);
    const { frames } = line;
    await speak(600);
    expect(line.frames).toBe(frames);
    expect(told()).toEqual([true]);
    expect(cuts).toEqual(['taken']);
    // The finger lifts, and presses again.
    radio.release();
    radio.press('team');
    await speak(600);
    expect(told()).toEqual([true, true]);
    expect(line.frames).toBeGreaterThan(frames);
  });

  it('leaves the explaining to the server when it gives a reason', async () => {
    const { radio, cuts } = await start();
    radio.press('all');
    await speak(400);
    net.onTalk({ t: 'talk', id: 'me', n: 0, to: 'all', on: false });
    line.errors.forEach((fn) => fn('Ask the host first if you want to talk to everyone.'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(radio.get().to).toBeNull();
    expect(cuts).toEqual([]);
  });

  it('does not silence whoever really is number 0 when my own press is refused', async () => {
    const { radio } = await start();
    net.onTalk({ t: 'talk', id: 'bob', n: 0, to: 'team', on: true });
    net.onVoice(0, frame());
    radio.press('all');
    await speak(400);
    net.onTalk({ t: 'talk', id: 'me', n: 0, to: 'all', on: false });
    await vi.advanceTimersByTimeAsync(100);
    expect(radio.get().talkers).toEqual([{ id: 'bob', to: 'team' }]);
    const played = starts.length;
    net.onVoice(0, frame());
    expect(starts.length).toBe(played + 1);
  });
});

describe('hearing others', () => {
  it('ends the right person, whatever number comes with it', async () => {
    const { radio } = await start();
    net.onTalk({ t: 'talk', id: 'bob', n: 0, to: 'team', on: true });
    net.onTalk({ t: 'talk', id: 'cat', n: 1, to: 'all', on: true });
    net.onTalk({ t: 'talk', id: 'cat', n: 0, to: 'all', on: false });
    await vi.advanceTimersByTimeAsync(10);
    expect(radio.get().talkers).toEqual([{ id: 'bob', to: 'team' }]);
  });

  it('lets the last words finish before it takes the name away', async () => {
    const { radio } = await start();
    net.onTalk({ t: 'talk', id: 'bob', n: 0, to: 'team', on: true });
    net.onVoice(0, frame());
    net.onTalk({ t: 'talk', id: 'bob', n: 0, to: 'team', on: false });
    await vi.advanceTimersByTimeAsync(250);
    expect(radio.get().talkers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(250);
    expect(radio.get().talkers).toHaveLength(0);
  });

  it('plays nothing with the radio off, but still says who is talking and how loudly', async () => {
    const { radio } = await start();
    radio.setOn(false);
    net.onTalk({ t: 'talk', id: 'bob', n: 0, to: 'team', on: true });
    net.onVoice(0, frame());
    await vi.advanceTimersByTimeAsync(250);
    expect(starts).toEqual([]);
    expect(radio.get().talkers).toHaveLength(1);
    expect(radio.loudness('bob')).toBeGreaterThan(0.5);
  });

  it('forgets who was talking when the signal goes, and when they go quiet for good', async () => {
    const { radio } = await start();
    net.onTalk({ t: 'talk', id: 'bob', n: 0, to: 'team', on: true });
    signal('lost');
    expect(radio.get().talkers).toHaveLength(0);
    signal('open');
    net.onTalk({ t: 'talk', id: 'bob', n: 0, to: 'team', on: true });
    await vi.advanceTimersByTimeAsync(5100);
    expect(radio.get().talkers).toHaveLength(0);
  });

  it('plays frames end to end, with no gap or overlap', async () => {
    await start();
    net.onTalk({ t: 'talk', id: 'bob', n: 0, to: 'team', on: true });
    starts = [];
    for (let i = 0; i < 10; i++) {
      net.onVoice(0, frame());
      await vi.advanceTimersByTimeAsync(160);
    }
    expect(starts).toHaveLength(10);
    // The first is a millisecond short, because its end needs the frame after it.
    for (let i = 2; i < 10; i++) expect(starts[i] - starts[i - 1]).toBeCloseTo(0.16, 5);
    expect(starts[1] - starts[0]).toBeCloseTo(0.159, 5);
  });
});
