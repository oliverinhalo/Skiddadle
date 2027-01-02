import { useSyncExternalStore } from 'react';
import {
  type Answer,
  type ClientMsg,
  type GameEvent,
  type GameInfo,
  type Letter,
  type Line,
  type LivePositions,
  type Replay,
  SOON,
  type Sent,
  type ServerMsg,
  type StateMsg,
  newest,
} from '../shared/protocol';
import { Refused } from './account';
import { carryOn } from './alone';
import { Outbox, type Unsent, called, worth } from './outbox';
import { SERVER, post, store } from './platform';

declare const __BUILD__: string;

export interface Snapshot {
  /** The code in the address bar, whether or not we are in that game yet. */
  code: string | null;
  link: 'idle' | 'connecting' | 'open' | 'lost';
  state: StateMsg | null;
  replay: Replay | null;
  /** Everything written or said to me in this game, in the order it got here. */
  lines: Line[];
  /** Why we were sent back to the start, if we were. */
  bye: string | null;
  /** What I did that has still not got through, once that takes longer than it should. */
  unsent: Unsent[];
  /** The line is slow, or keeps breaking. */
  weak: boolean;
  /** Without a line: when it broke, and when the server was last heard from all the same. */
  lostAt: number;
  wordAt: number;
}

type Talk = Extract<ServerMsg, { t: 'talk' }>;
/** Sound waiting to leave the phone, in bytes. Any more than about a second, and it would hold up everything else. */
const SOUND_WAITING = 9000;

/** `meet` is when the game is, if it was planned for later. */
type Tokens = Record<string, { token: string; at: number; meet?: number }>;

/** A game this phone is in. `at` is when it was planned for, or 0. */
export interface Mine {
  code: string;
  at: number;
  /** The host's name, unless there was no signal to ask for it. */
  host: string;
}
/** A game is worth going back to for this long. */
const WORTH_BACK = 6 * 3600_000;

/** The game as it was when the page closed. Another version of the app might not understand it. */
interface Last {
  build: string;
  code: string | null;
  at: number;
  skew: number;
  state: StateMsg;
}
/** Longer than any game. */
const LAST = 4 * 3600_000;
/** An answer normally takes a fraction of this. Any longer and it is worth saying that something has not gone yet. */
const SLOW_ANSWER = 2500;
/** No answer, or only a part of one. It says nothing about whether the server did what it was asked. */
export const lostAnswer = (e: unknown) => e instanceof TypeError || e instanceof SyntaxError || e instanceof DOMException;
/** What a slow line takes to answer a ping, and how many such answers in a row make it one. */
const SLOW_PING = 1200;
const SLOW_TIMES = 3;
/** A line can take a few trips back and forth to open, so on a poor signal every other try is given longer. */
const PATIENCE = [10_000, 15_000];
/** Somebody who was there this long ago still is, more or less. Letters come more often than this. */
const STILL_THERE = 12_000;
/** Each letter is a request of its own, and there are only so many of those in a day. */
const LETTER_EVERY = 5000;

const BYE = {
  gone: 'That game has finished or does not exist.',
  kicked: 'The host removed you from the game.',
  full: 'That game is full.',
  replaced: 'You opened this game somewhere else.',
} as const;

class Net {
  private snap: Snapshot = { code: null, link: 'idle', state: null, replay: null, lines: [], bye: null, unsent: [], weak: false, lostAt: 0, wordAt: 0 };
  private subs = new Set<() => void>();
  private eventSubs = new Set<(e: GameEvent, s: StateMsg) => void>();
  private errorSubs = new Set<(msg: string) => void>();
  /** Voices: who has started or stopped, and one frame of someone's sound. The radio sets these. */
  onTalk: (m: Talk) => void = () => {};
  onVoice: (n: number, frame: Uint8Array) => void = () => {};
  /** The steps sent after a break in the signal have arrived, up to this one. The trail sets this. */
  onKept: (until: number) => void = () => {};
  /** What goes into a letter besides what was tapped. The locator and the trail each add their own. */
  cargo: (() => Partial<Letter>)[] = [];
  private outbox = new Outbox();
  private ws: WebSocket | null = null;
  private hello: ClientMsg | null = null;
  private retry = 0;
  private retryTimer = 0;
  private heardAt = 0;
  /** The server knows who is on this line. Before that it would not take anything numbered. */
  private known = false;
  /** Tries in a row that came to nothing. */
  private hung = 0;
  private pingAt = 0;
  private slow = 0;
  private tickAt = Date.now();
  private writing = false;
  private making: { practice: boolean; key: string } | null = null;
  private hurry = false;
  private wroteAt = 0;
  /** For a game as it was when the page closed: how old that is. */
  private wordAt = 0;
  private skew = -Infinity;
  /** Games left behind that may not know it yet, by code, with the key this phone had there. */
  private left = store.get<Record<string, string>>('left', {});
  private parting = false;
  /** Kept out of React: these move many times a second and only the map cares. */
  live: LivePositions = {};
  /** When they were there, in server time. */
  private liveAt = 0;
  /** When that was, if it has been too long to say that they still are. Null while it is good. */
  get staleSince(): number | null {
    return this.snap.link === 'open' || this.now() - this.liveAt < STILL_THERE ? null : this.liveAt;
  }

  constructor() {
    setInterval(() => {
      // Timers sleep while the page is out of sight, and then a quiet line says nothing about the signal.
      const awake = Date.now() - this.tickAt < 8000;
      this.tickAt = Date.now();
      this.beat();
      if (awake && !this.lively) this.write();
      this.drop();
      void this.sayGoodbyes();
    }, 5000);
    setInterval(() => this.goOn(), 1000);
    const turn = () => (document.visibilityState === 'visible' ? this.check() : this.putAway());
    document.addEventListener('visibilitychange', turn);
    window.addEventListener('pagehide', () => this.putAway());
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
  now = () => Date.now() + (this.ahead ?? 0);
  /** How far the server's clock is ahead of this phone's. Null before anything has come from it. */
  private get ahead(): number | null {
    return this.skew === -Infinity ? null : this.skew;
  }

  private update(patch: Partial<Snapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.subs.forEach((fn) => fn());
  }

  // ---- getting into a game -----------------------------------------------------

  private tokens = () => store.get<Tokens>('games', {});

  token(code: string): string | undefined {
    return this.tokens()[code]?.token;
  }

  /**
   * The game this phone was in and that is still on, if the page was closed on the way, and those that are still to come.
   * `sure` is false if the server did not say so about all of them.
   */
  async unfinished(): Promise<{ on: Mine | null; planned: Mine[]; sure: boolean }> {
    let sure = true;
    const found = await Promise.all(this.recent().map(async ([code, { meet = 0 }]): Promise<Mine | null> => {
      // With no signal, what was planned is still planned.
      const kept = meet ? { code, at: meet, host: '' } : null;
      try {
        const res = await fetch(`${SERVER}/api/games/${code}`);
        if (res.status === 404) {
          this.remember(code, null);
          return null;
        }
        if (!res.ok) throw new Error(`${res.status}`);
        const { phase, practice, meetAt, host } = (await res.json()) as GameInfo;
        if (!practice && phase === 'lobby') this.notePlan({ code, meetAt: meetAt ?? 0 });
        return practice || phase === 'ended' ? null : { code, at: meetAt ?? 0, host };
      } catch {
        sure = false;
        return kept;
      }
    }));
    const mine = found.filter((it) => it !== null);
    const later = (it: Mine) => it.at > this.now() + SOON;
    return { on: mine.find((it) => !later(it)) ?? null, planned: mine.filter(later).sort((a, b) => a.at - b.at), sure };
  }

  /** Newest first. Every one costs a question to the server, so there are only a few, besides what was planned. */
  private recent = () =>
    Object.entries(this.tokens())
      .filter(([, v]) => Date.now() - Math.max(v.at, v.meet ?? 0) < WORTH_BACK)
      .sort((a, b) => b[1].at - a[1].at)
      .filter(([, v], i) => i < 3 || v.meet);

  /** Keeps the last few, and whatever is still to come. */
  private remember(code: string, token: string | null, meet = this.tokens()[code]?.meet ?? 0) {
    const all = this.tokens();
    if (token) all[code] = { token, at: Date.now(), ...(meet && { meet }) };
    else delete all[code];
    const last = (v: Tokens[string]) => Math.max(v.at, v.meet ?? 0);
    const recent = Object.entries(all).sort((a, b) => last(b[1]) - last(a[1])).slice(0, 8);
    store.set('games', Object.fromEntries(recent));
  }

  /** So that the first screen can say when it is, also where there is no signal. */
  private notePlan({ code, meetAt }: Pick<StateMsg['game'], 'code' | 'meetAt'>) {
    const mine = this.tokens()[code];
    if (!mine || (mine.meet ?? 0) === meetAt) return;
    this.remember(code, mine.token, meetAt);
    this.update({});
  }

  /** When a game this phone is in was planned for, as far as it knows. 0 if it is not in it, or it has begun. */
  planOf = (code: string) => this.tokens()[code]?.meet ?? 0;

  /** Points the app at a code, and slips straight back in if we were already playing. */
  visit(code: string | null) {
    if (code === this.snap.code) return;
    this.hangUp();
    this.live = {};
    this.outbox.clear();
    if (code) this.outbox.load(code);
    this.update({ code, link: 'idle', state: null, replay: null, lines: [], unsent: this.outbox.list, lostAt: 0 });
    const path = code ? `/${code}` : '/';
    if (location.pathname !== path) history.pushState(null, '', path);
    const token = code && this.token(code);
    if (token) this.open({ t: 'resume', token });
  }

  async create(name: string, practice: boolean) {
    // With little signal the answer can get lost when the game is there already. Asking again with the same key finds it.
    if (this.making?.practice !== practice) this.making = { practice, key: [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('') };
    const { key } = this.making;
    const ask = async () => {
      const res = await fetch(`${SERVER}/api/games`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ practice, key }),
        // Safari has this from 16.
        signal: AbortSignal.timeout?.(10_000),
      });
      if (res.status === 429) throw new Error('Too many new games at once. Wait a minute.');
      if (!res.ok) {
        const body = await res.json().catch(() => null) as { error?: string } | null;
        throw new Refused(body?.error || 'Could not make a game. Try again.', res.status);
      }
      return (await res.json()) as { code: string; hostKey: string };
    };
    const { code, hostKey } = await ask().catch(async (e) => {
      // The server said no, and would say so again.
      if (!lostAnswer(e)) throw e;
      await new Promise((done) => setTimeout(done, 1000));
      return ask();
    });
    this.making = null;
    this.update({ bye: null });
    this.visit(code);
    this.open({ t: 'join', name, hostKey });
  }

  /** The game with this code, if there is one. */
  async find(code: string): Promise<GameInfo | null> {
    const res = await fetch(`${SERVER}/api/games/${code}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('Could not reach the server. Check your signal.');
    return (await res.json()) as GameInfo;
  }

  join(name: string) {
    if (!this.snap.code) return;
    this.update({ bye: null });
    this.open({ t: 'join', name });
  }

  leave() {
    this.say({ t: 'leave' });
    this.outbox.clear();
    this.outbox.save(null);
    const { code } = this.snap;
    const token = code && this.token(code);
    if (token) {
      this.setLeft({ ...this.left, [code]: token });
      this.remember(code, null);
    }
    this.visit(null);
    void this.sayGoodbyes();
  }

  /** A page opened again where there is no signal shows the game as it was, and not the first screen. */
  private putAway() {
    const { code, state } = this.snap;
    this.outbox.save(code);
    const on = state && state.game.phase !== 'ended';
    store.set('last', on ? { build: __BUILD__, code, at: Date.now(), skew: this.skew, state } satisfies Last : null);
  }

  private last(): StateMsg | null {
    const last = store.get<Last | null>('last', null);
    if (last?.build !== __BUILD__ || last.code !== this.snap.code || Date.now() - last.at > LAST) return null;
    this.skew = Math.max(this.skew, last.skew);
    this.wordAt = last.at;
    return last.state;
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

  /** With no signal, a phone can still tell for itself whether it is in the zone. The next word from the server settles it. */
  guessOutside(outside: boolean) {
    const { state, link } = this.snap;
    if (!state || link !== 'lost' || outside === (state.you.outsideSince !== null)) return;
    this.update({ state: { ...state, you: { ...state.you, outsideSince: outside ? this.now() : null } } });
  }

  /** Nor does the clock stop where there is no signal. */
  private goOn() {
    const { state, link } = this.snap;
    if (!state || link !== 'lost') return;
    const next = carryOn(state, this.now());
    if (next !== state) this.update({ state: next });
  }

  // ---- what has to get through ---------------------------------------------------

  /**
   * True if it has gone, or will go as soon as there is signal. What a person did is kept until the server has it, for as
   * long as it is worth doing. Anything else there will soon be a newer one of.
   */
  send(m: ClientMsg): boolean {
    const ms = this.hello ? worth(m, this.snap.state, this.now()) : 0;
    if (!ms) return this.say(m);
    const stuck = !this.known || this.snap.link !== 'open';
    const one = this.outbox.add(m, ms, stuck);
    if (!one) return false;
    if (this.known) this.say(this.outbox.wrap(one, this.ahead));
    if (stuck) {
      this.outbox.save(this.snap.code);
      this.showUnsent();
      this.write(m.t === 'pause' && !!m.help);
    } else setTimeout(() => this.showUnsent(), SLOW_ANSWER);
    return true;
  }

  private showUnsent() {
    const { link, unsent } = this.snap;
    const now = Date.now();
    const list = this.outbox.list.filter((u) => link !== 'open' || now - u.at >= SLOW_ANSWER);
    if (list.length !== unsent.length || list.some((u, i) => u !== unsent[i])) this.update({ unsent: list });
  }

  private got(n: number) {
    this.outbox.got(n);
    if (!this.outbox.list.length) this.outbox.save(null);
    this.showUnsent();
  }

  /** Gives up on what has waited too long, and says so. */
  private drop() {
    const late = this.outbox.late();
    if (!late.length) return;
    this.outbox.save(this.snap.link === 'open' ? null : this.snap.code);
    this.showUnsent();
    for (const what of new Set(late.map((u) => called(u.m)))) this.problem(`Your ${what} never got through. There was no signal for too long.`);
  }

  private problem(msg: string) {
    for (const fn of this.errorSubs) fn(msg);
  }

  // ---- without a line ------------------------------------------------------------

  /**
   * Where a line will not open or hold, one short request may still get through. So this is one with everything in it both
   * ways: what was done, where this phone is and has been, and what the game is like now. Never two at once.
   */
  write(hurry = false) {
    const { hello } = this;
    const { code, state } = this.snap;
    if (hello?.t !== 'resume' || !code || state?.game.phase === 'ended') return;
    if (this.writing) return void (this.hurry ||= hurry);
    if (!hurry && Date.now() - this.wroteAt < LETTER_EVERY) return;
    this.writing = true;
    this.hurry = false;
    this.wroteAt = Date.now();
    const letter: Letter = { sent: this.outbox.due(this.ahead), since: this.since || undefined };
    for (const more of this.cargo) Object.assign(letter, more());
    void post<Answer>(`/api/games/${code}/letter`, hello.token, letter).then((answer) => {
      this.writing = false;
      // Somebody may have left in the meantime, or be in another game.
      if (this.snap.code !== code || this.hello?.t !== 'resume') return;
      if (answer) this.read(answer);
      if (this.hurry) this.write(true);
    });
  }

  private read({ state, lines, got, kept, problems }: Answer) {
    this.skew = Math.max(this.skew, state.now - Date.now());
    const { link, state: old } = this.snap;
    if (link !== 'open' && (!old || state.now >= old.now)) {
      this.live = state.live;
      this.liveAt = state.now;
      this.update({ state, link: 'lost', wordAt: Date.now() });
    }
    if (lines.length) this.addLines(lines);
    this.got(got);
    if (kept !== undefined) this.onKept(kept);
    problems.forEach((msg) => this.problem(msg));
    // There is signal, so a line may open now. One that is being opened gets its time.
    if (!this.ws) this.check();
    else if (this.ws.readyState === WebSocket.OPEN && !this.lively) this.reopen();
  }

  /** The last line this phone has all of. */
  private get since(): number {
    const { lines } = this.snap;
    const growing = lines.findIndex((l) => l.said === 'part');
    return (growing < 0 ? lines.at(-1) : lines[growing - 1])?.id ?? 0;
  }

  private addLines(lines: Line[]) {
    // One that grows comes again each time.
    const known = new Map([...this.snap.lines, ...lines].map((l) => [l.id, l]));
    this.update({ lines: newest([...known.values()].sort((a, b) => a.id - b.id)) });
  }

  // ---- the socket ----------------------------------------------------------------

  /** Whether the server has been heard from lately. It answers a ping every few seconds, so silence means trouble. */
  get lively() {
    return this.ws?.readyState === WebSocket.OPEN && Date.now() - this.heardAt < 10_000;
  }

  private say(m: Sent): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  /** One frame of my voice. A phone with hardly any signal leaves some out, rather than send it all late. False if it did. */
  sendVoice(frame: Uint8Array<ArrayBuffer>): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN || this.ws.bufferedAmount >= SOUND_WAITING) return false;
    this.ws.send(frame);
    return true;
  }

  private open(hello: ClientMsg) {
    this.hangUp();
    this.hello = hello;
    const code = this.snap.code!;
    this.update({ link: this.snap.state ? 'lost' : 'connecting', ...(this.snap.link === 'open' && this.broken()) });
    const ws = new WebSocket(`${SERVER.replace(/^http/, 'ws')}/api/games/${code}/ws`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.heardAt = Date.now();
    ws.onopen = () => this.hello && ws.send(JSON.stringify(this.hello.t === 'resume' ? { ...this.hello, since: this.since || undefined } : this.hello));
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      this.heardAt = Date.now();
      if (typeof e.data !== 'string') {
        const sound = new Uint8Array(e.data as ArrayBuffer);
        this.onVoice(sound[0], sound.subarray(1));
      } else if (e.data === 'pong') this.feel(this.pingAt ? Date.now() - this.pingAt : 0);
      else this.receive(JSON.parse(e.data) as ServerMsg);
    };
    ws.onclose = () => this.ws === ws && this.lost();
  }

  private receive(m: ServerMsg) {
    switch (m.t) {
      case 'welcome':
        this.retry = this.hung = this.wordAt = 0;
        this.hello = { t: 'resume', token: m.token };
        this.remember(this.snap.code!, m.token);
        this.known = true;
        this.outbox.got(m.got ?? 0);
        this.drop();
        for (const one of this.outbox.due(this.ahead)) this.say(one);
        if (this.snap.weak) this.say({ t: 'line', weak: true });
        this.showUnsent();
        break;
      case 'got':
        this.got(m.n);
        break;
      case 'state':
        this.skew = Math.max(this.skew, m.now - Date.now());
        this.live = m.live;
        this.liveAt = m.now;
        if (m.game.meetAt !== this.snap.state?.game.meetAt) this.notePlan(m.game);
        this.update({
          state: m,
          link: 'open',
          replay: m.game.phase === 'ended' ? this.snap.replay : null,
          // Sides are drawn again for the next round, so what one side said must not be there for the other.
          lines: m.game.phase === 'lobby' && this.snap.lines.some((l) => l.to === 'team') ? this.snap.lines.filter((l) => l.to === 'all') : this.snap.lines,
        });
        this.showUnsent();
        break;
      case 'pos':
        this.skew = Math.max(this.skew, m.now - Date.now());
        this.live = m.live;
        this.liveAt = m.now;
        break;
      case 'event':
        if (this.snap.state) for (const fn of this.eventSubs) fn(m.e, this.snap.state);
        break;
      case 'error':
        this.problem(m.msg);
        if (!this.snap.state) {
          this.hangUp();
          this.update({ link: 'idle' });
        }
        break;
      case 'replay':
        this.update({ replay: m.replay });
        break;
      case 'route': {
        // Without a replay yet, this is in the one that comes.
        const { replay } = this.snap;
        if (replay) this.update({ replay: { ...replay, tracks: { ...replay.tracks, [m.id]: m.track } } });
        break;
      }
      case 'kept':
        this.onKept(m.until);
        break;
      case 'lines':
      case 'said':
        this.addLines(m.lines);
        break;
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

  /** What to remember of a line that was there until now. */
  private broken(): Partial<Snapshot> {
    this.slow = SLOW_TIMES;
    return { lostAt: Date.now(), wordAt: this.wordAt || this.heardAt, weak: true };
  }

  /** How long the server took to answer. Poor signal shows in that long before the line breaks. */
  private feel(ms: number) {
    this.pingAt = 0;
    this.slow = Math.max(0, Math.min(SLOW_TIMES, this.slow + (ms > SLOW_PING ? 1 : -1)));
    const weak = this.slow === SLOW_TIMES || (this.slow > 0 && this.snap.weak);
    if (weak === this.snap.weak) return;
    this.update({ weak });
    this.say({ t: 'line', weak });
  }

  private lost() {
    this.ws = null;
    this.known = false;
    if (!this.hello) return;
    const state = this.snap.state ?? (this.hello.t === 'resume' ? this.last() : null);
    this.update({ state, link: state ? 'lost' : 'connecting', ...((this.snap.link === 'open' || !this.snap.lostAt) && this.broken()) });
    this.showUnsent();
    if (this.outbox.list.length) this.outbox.save(this.snap.code);
    const wait = Math.min(8000, 400 * 2 ** this.retry++) * (0.7 + Math.random() * 0.6);
    clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => this.hello && this.open(this.hello), wait);
  }

  private hangUp() {
    clearTimeout(this.retryTimer);
    const ws = this.ws;
    this.ws = null;
    this.known = false;
    this.hello = null;
    this.pingAt = 0;
    ws?.close();
  }

  /** Phones drop sockets silently, so listen for our own echo. Also called by hand where timers may be asleep. */
  beat() {
    const { ws } = this;
    if (!ws) return;
    const quiet = Date.now() - this.heardAt;
    if (ws.readyState !== WebSocket.OPEN) {
      // One opened with no signal can hang for minutes, long after the signal is back.
      if (quiet > PATIENCE[this.hung % PATIENCE.length]) {
        this.hung++;
        // That was long enough a wait already.
        this.retry = 0;
        this.lost();
        ws.close();
      }
      return;
    }
    if (quiet > 14_000) return this.reopen();
    // One that has not been answered yet counts from when it was first asked.
    this.pingAt ||= Date.now();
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

  /** The server learns who is signed in when a line opens. */
  tellAccount = () => this.reopen();

  private reopen() {
    if (this.hello) this.open(this.hello);
  }
}

export const net = new Net();
export const useNet = () => useSyncExternalStore(net.subscribe, net.get);
