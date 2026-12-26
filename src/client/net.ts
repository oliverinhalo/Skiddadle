import { useSyncExternalStore } from 'react';
import {
  type ClientMsg,
  type GameEvent,
  LINES_KEPT,
  type Line,
  type LivePositions,
  type Replay,
  type ServerMsg,
  type StateMsg,
} from '../shared/protocol';
import { SERVER, store } from './platform';

export interface Snapshot {
  /** The code in the address bar, whether or not we are in that game yet. */
  code: string | null;
  link: 'idle' | 'connecting' | 'open' | 'lost';
  state: StateMsg | null;
  replay: Replay | null;
  /** Everything written to me in this game, oldest first. */
  lines: Line[];
  /** Why we were sent back to the start, if we were. */
  bye: string | null;
}

type Talk = Extract<ServerMsg, { t: 'talk' }>;
/** Sound waiting to leave the phone, in bytes. Any more than about a second, and it would hold up everything else. */
const SOUND_WAITING = 9000;

type Tokens = Record<string, { token: string; at: number }>;

const BYE = {
  gone: 'That game has finished or does not exist.',
  kicked: 'The host removed you from the game.',
  full: 'That game is full.',
  replaced: 'You opened this game somewhere else.',
} as const;

class Net {
  private snap: Snapshot = { code: null, link: 'idle', state: null, replay: null, lines: [], bye: null };
  private subs = new Set<() => void>();
  private eventSubs = new Set<(e: GameEvent, s: StateMsg) => void>();
  private errorSubs = new Set<(msg: string) => void>();
  /** Voices: who has started or stopped, and one frame of someone's sound. The radio sets these. */
  onTalk: (m: Talk) => void = () => {};
  onVoice: (n: number, frame: Uint8Array) => void = () => {};
  private ws: WebSocket | null = null;
  private hello: ClientMsg | null = null;
  private retry = 0;
  private retryTimer = 0;
  private heardAt = 0;
  private skew = -Infinity;
  /** Games left behind that may not know it yet, by code, with the key this phone had there. */
  private left = store.get<Record<string, string>>('left', {});
  private parting = false;
  /** Kept out of React: these move many times a second and only the map cares. */
  live: LivePositions = {};

  constructor() {
    setInterval(() => {
      this.beat();
      void this.sayGoodbyes();
    }, 5000);
    const wake = () => document.visibilityState === 'visible' && this.check();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', () => this.check());
  }

  // ---- reading ---------------------------------------------------------------

  get = () => this.snap;
  subscribe = (fn: () => void) => {
    this.subs.add(fn);
    return () => void this.subs.delete(fn);
  };
  onEvent(fn: (e: GameEvent, s: StateMsg) => void) {
    this.eventSubs.add(fn);
    return () => void this.eventSubs.delete(fn);
  }
  onError(fn: (msg: string) => void) {
    this.errorSubs.add(fn);
    return () => void this.errorSubs.delete(fn);
  }

  /** Server time. Every message is a sample; the least delayed one is the truest. */
  now = () => Date.now() + (this.skew === -Infinity ? 0 : this.skew);

  private update(patch: Partial<Snapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.subs.forEach((fn) => fn());
  }

  // ---- getting into a game -----------------------------------------------------

  private tokens = () => store.get<Tokens>('games', {});

  token(code: string): string | undefined {
    return this.tokens()[code]?.token;
  }

  /** A game this phone was in and that is still on, if the page was closed on the way. */
  async unfinished(): Promise<string | null> {
    const recent = Object.entries(this.tokens())
      .filter(([, v]) => Date.now() - v.at < 6 * 3600_000)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, 3);
    for (const [code] of recent) {
      try {
        const res = await fetch(`${SERVER}/api/games/${code}`);
        if (res.status === 404) this.remember(code, null);
        if (!res.ok) continue;
        const { phase, practice } = (await res.json()) as { phase: string; practice: boolean };
        if (phase !== 'ended' && !practice) return code;
      } catch {
        return null;
      }
    }
    return null;
  }

  private remember(code: string, token: string | null) {
    const all = this.tokens();
    if (token) all[code] = { token, at: Date.now() };
    else delete all[code];
    const recent = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 8);
    store.set('games', Object.fromEntries(recent));
  }

  /** Points the app at a code, and slips straight back in if we were already playing. */
  visit(code: string | null) {
    if (code === this.snap.code) return;
    this.hangUp();
    this.update({ code, link: 'idle', state: null, replay: null, lines: [] });
    const path = code ? `/${code}` : '/';
    if (location.pathname !== path) history.pushState(null, '', path);
    const token = code && this.token(code);
    if (token) this.open({ t: 'resume', token });
  }

  async create(name: string, practice: boolean) {
    const res = await fetch(`${SERVER}/api/games`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ practice }),
    });
    if (res.status === 429) throw new Error('Too many new games at once. Wait a minute.');
    if (!res.ok) throw new Error('Could not make a game. Try again.');
    const { code, hostKey } = (await res.json()) as { code: string; hostKey: string };
    this.update({ bye: null });
    this.visit(code);
    this.open({ t: 'join', name, hostKey });
  }

  async exists(code: string): Promise<boolean> {
    const res = await fetch(`${SERVER}/api/games/${code}`);
    if (res.status === 404) return false;
    if (!res.ok) throw new Error('Could not reach the server. Check your signal.');
    return true;
  }

  join(name: string) {
    if (!this.snap.code) return;
    this.update({ bye: null });
    this.open({ t: 'join', name });
  }

  leave() {
    this.send({ t: 'leave' });
    const { code } = this.snap;
    const token = code && this.token(code);
    if (token) {
      this.setLeft({ ...this.left, [code]: token });
      this.remember(code, null);
    }
    this.visit(null);
    void this.sayGoodbyes();
  }

  private setLeft(left: Record<string, string>) {
    this.left = left;
    store.set('left', left);
  }

  /** The line may have been dead when someone left, so say it once more by another way, until the server answers. */
  private async sayGoodbyes() {
    if (this.parting) return;
    this.parting = true;
    for (const [code, token] of Object.entries(this.left)) {
      const res = await fetch(`${SERVER}/api/games/${code}/leave`, { method: 'POST', headers: { authorization: `Bearer ${token}` } }).catch(() => null);
      if (!res || res.status === 429 || res.status >= 500) continue;
      const { [code]: said, ...rest } = this.left;
      if (said === token) this.setLeft(rest);
    }
    this.parting = false;
  }

  dismissBye() {
    this.update({ bye: null });
  }

  // ---- the socket ----------------------------------------------------------------

  /** Whether the server has been heard from lately. It answers a ping every few seconds, so silence means trouble. */
  get lively() {
    return this.ws?.readyState === WebSocket.OPEN && Date.now() - this.heardAt < 10_000;
  }

  send(m: ClientMsg): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  /** One frame of my voice. A phone with hardly any signal leaves some out, rather than send it all late. */
  sendVoice(frame: Uint8Array<ArrayBuffer>) {
    if (this.ws?.readyState === WebSocket.OPEN && this.ws.bufferedAmount < SOUND_WAITING) this.ws.send(frame);
  }

  private open(hello: ClientMsg) {
    this.hangUp();
    this.hello = hello;
    const code = this.snap.code!;
    this.update({ link: this.snap.state ? 'lost' : 'connecting' });
    const ws = new WebSocket(`${SERVER.replace(/^http/, 'ws')}/api/games/${code}/ws`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.heardAt = Date.now();
    ws.onopen = () => ws.send(JSON.stringify(this.hello));
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      this.heardAt = Date.now();
      if (typeof e.data !== 'string') {
        const sound = new Uint8Array(e.data as ArrayBuffer);
        this.onVoice(sound[0], sound.subarray(1));
      } else if (e.data !== 'pong') this.receive(JSON.parse(e.data) as ServerMsg);
    };
    ws.onclose = () => this.ws === ws && this.lost();
  }

  private receive(m: ServerMsg) {
    switch (m.t) {
      case 'welcome':
        this.retry = 0;
        this.hello = { t: 'resume', token: m.token };
        this.remember(this.snap.code!, m.token);
        break;
      case 'state':
        this.skew = Math.max(this.skew, m.now - Date.now());
        this.live = m.live;
        this.update({
          state: m,
          link: 'open',
          replay: m.game.phase === 'ended' ? this.snap.replay : null,
          // Sides are drawn again for the next round, so what one side said must not be there for the other.
          lines: m.game.phase === 'lobby' && this.snap.lines.some((l) => l.to === 'team') ? this.snap.lines.filter((l) => l.to === 'all') : this.snap.lines,
        });
        break;
      case 'pos':
        this.skew = Math.max(this.skew, m.now - Date.now());
        this.live = m.live;
        break;
      case 'event':
        if (this.snap.state) for (const fn of this.eventSubs) fn(m.e, this.snap.state);
        break;
      case 'error':
        for (const fn of this.errorSubs) fn(m.msg);
        if (!this.snap.state) {
          this.hangUp();
          this.update({ link: 'idle' });
        }
        break;
      case 'replay':
        this.update({ replay: m.replay });
        break;
      case 'lines': {
        // All of them come again after a break in the signal.
        const known = new Map([...this.snap.lines, ...m.lines].map((l) => [l.id, l]));
        this.update({ lines: [...known.values()].sort((a, b) => a.id - b.id).slice(-LINES_KEPT) });
        break;
      }
      case 'talk':
        this.onTalk(m);
        break;
      case 'bye':
        if (m.why !== 'replaced' && this.snap.code) this.remember(this.snap.code, null);
        this.visit(null);
        this.update({ bye: BYE[m.why] });
        break;
    }
  }

  private lost() {
    this.ws = null;
    if (!this.hello) return;
    this.update({ link: this.snap.state ? 'lost' : 'connecting' });
    const wait = Math.min(8000, 400 * 2 ** this.retry++) * (0.7 + Math.random() * 0.6);
    clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => this.hello && this.open(this.hello), wait);
  }

  private hangUp() {
    clearTimeout(this.retryTimer);
    const ws = this.ws;
    this.ws = null;
    this.hello = null;
    this.live = {};
    ws?.close();
  }

  /** Phones drop sockets silently, so listen for our own echo. Also called by hand where timers may be asleep. */
  beat() {
    const { ws } = this;
    if (!ws) return;
    const quiet = Date.now() - this.heardAt;
    if (ws.readyState !== WebSocket.OPEN) {
      // One opened with no signal can hang for minutes, long after the signal is back.
      if (quiet > 10_000) {
        this.lost();
        ws.close();
      }
      return;
    }
    if (quiet > 14_000) return this.reopen();
    ws.send('ping');
  }

  private check() {
    if (!this.hello) return;
    if (!this.ws) {
      this.retry = 0;
      this.open(this.hello);
    } else if (Date.now() - this.heardAt > (this.ws.readyState === WebSocket.OPEN ? 8000 : 2000)) {
      this.reopen();
    }
  }

  private reopen() {
    if (this.hello) this.open(this.hello);
  }
}

export const net = new Net();
export const useNet = () => useSyncExternalStore(net.subscribe, net.get);
