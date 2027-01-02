import { DurableObject } from 'cloudflare:workers';
import {
  type Answer,
  type Channel,
  type ClientMsg,
  type GameInfo,
  LETTER_PART,
  type Letter,
  type Line,
  MAX_PLAYERS,
  NEEDS_PASS,
  type Replay,
  type Role,
  type Sent,
  type ServerMsg,
  type Track,
  VOICE,
} from '../shared/protocol';
import { prepareArchivedRun } from './accounts';
import { noteAwake } from './allowance';
import { type Env, freeHosting } from './env';
import { calendarFile } from './calendar';
import { Game, type GameData, type Player, Refused, type Speech, type Step, randomId } from './game';
import { type Notice, sendNotice } from './push';
import { Scribe, type Speaker } from './scribe';

const TICK = 1000;
/** A phone on a poor line hears where people are once in this many ticks. */
const WEAK_TICKS = 4;
const SAVE_EVERY = 10_000;
/** Changes closer together than this share one write, and one message to each phone. */
const SAVE_GAP = 1000;
const TELL_GAP = 200;
/** How many ticks are counted together. An update in between loses no more than these. */
const COUNT_EVERY = 300;
/** With nobody connected and nothing heard for this long, the clock stops until somebody is back. */
const EMPTY_AFTER = 60_000;
const MAX_MESSAGE = 8192;
/** As many steps as there can be in one message, and some messages besides. */
export const MAX_LETTER = 24_000;
/** Steps of a route closer together than this are the same one twice. */
const STEP_GAP = 2500;
/** Per connection, per second. Far more than the app ever sends. */
const MAX_RATE = 30;
/** Bits of sound per connection. Talking takes 6.25 a second, and a stalled phone catches up in one go. */
const SOUND_RATE = 10;
const SOUND_BURST = 40;
/** Starting to talk uses up this many, so that nobody can click on and off at everyone. */
const START_COST = 5;
/** Its header, and at least something to hear. */
const MIN_SOUND = 5;
/** A phone this many bytes behind, about two seconds, is better off missing a little. */
const BACKED_UP = 24_000;

/** The round before, for guests who make an account once it is over. Goes when the room goes. */
interface LastRound {
  runId: string;
  guests: string[];
  d: GameData;
  anonymous: string[];
  replay: Replay;
}

/** Somebody talking just now. Never stored. */
interface Talk {
  ws: WebSocket;
  to: Channel;
  /** Stands for them in front of every bit of sound. */
  n: number;
  /** Their side when they began. What they started saying to one side must not end on the other. */
  role: Role;
  /** The phones that know they are talking. */
  told: Set<WebSocket>;
  timer: ReturnType<typeof setTimeout>;
  /** Writes down what those who hear it now are told. */
  notes: { speech: Speech; scribe: Scribe } | null;
}

/** Where the answer to something goes: down the line it came by, or into the reply to a letter. */
type Back = WebSocket | ((problem: string) => void);

/** What a phone does not have yet. A line that was still growing when it lost its signal comes again. */
const linesSince = (lines: Line[], since: unknown) => (typeof since === 'number' ? lines.filter((l) => l.id > since) : lines);

/** One of these per game code. Holds the sockets, the clock and the storage. */
export class GameRoom extends DurableObject<Env> {
  private game: Game | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private savedAt = 0;
  private saving: ReturnType<typeof setTimeout> | null = null;
  private toldAt = 0;
  private telling: ReturnType<typeof setTimeout> | null = null;
  private alarmAt = 0;
  /** All that each phone was last sent, apart from the time and the live positions. */
  private views = new WeakMap<WebSocket, string>();
  /** The live positions each phone was last sent. */
  private shown = new WeakMap<WebSocket, string>();
  /** Phones on a poor line, which are told where people are less often. */
  private weak = new WeakSet<WebSocket>();
  private ticks = 0;
  /** Of those, the ones that nobody has counted yet. */
  private awake = 0;
  private rates = new WeakMap<WebSocket, { second: number; count: number }>();
  /** By player. */
  private talks = new Map<string, Talk>();
  private speakers = new Map<string, Speaker>();
  private sound = new WeakMap<WebSocket, { left: number; at: number }>();
  private accountPlayers: Record<string, string> = {};
  /** Steps came in after the end, so what is in the accounts lacks them. */
  private patched = false;
  /** How many times steps were put away, and where they led. See `tracks`. */
  private parts = 0;
  private routes: { from: string; all: Record<string, Track> } | null = null;
  private saves: Promise<void> = Promise.resolve();
  /** Who can still get the last round, once that has been looked up. */
  private guests: string[] | null = null;
  /** Whose hosting pass pays for this room, claimed when the game actually starts. */
  private ownerAccountId: string | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get<GameData>('game');
      this.accountPlayers = await ctx.storage.get<Record<string, string>>('accountPlayers') ?? {};
      this.ownerAccountId = await ctx.storage.get<string | null>('ownerAccountId') ?? null;
      if (!saved) return;
      this.game = new Game(saved);
      for (const id of Object.keys(this.accountPlayers)) this.game.holders.add(id);
      this.makeTrail(saved.startedAt);
      // Sockets survive hibernation but not a crash, so trust them over the saved flags.
      const open = new Set(this.sockets().map(([, id]) => id));
      for (const p of saved.players) if (!p.bot) this.game.setOnline(p.id, open.has(p.id), Date.now());
      this.run();
      if (saved.phase === 'ended') ctx.waitUntil(this.archiveFinished());
    });
  }

  async create(code: string, practice: boolean, ownerAccountId: string | null = null, key: string | null = null): Promise<string | null> {
    if (this.game) return key && key === (await this.ctx.storage.get('madeWith')) && ownerAccountId === this.ownerAccountId ? this.game.d.hostKey : null;
    const hostKey = randomId(24);
    this.makeTrail(0);
    this.game = new Game(Game.create(code, hostKey, practice, Date.now()));
    this.ownerAccountId = ownerAccountId;
    if (ownerAccountId) await this.ctx.storage.put('ownerAccountId', ownerAccountId);
    if (key) await this.ctx.storage.put('madeWith', key);
    await this.save();
    return hostKey;
  }

  /**
   * Claims a pass the first time this room starts, not when the lobby is created. It comes from whoever made the game,
   * or else from whoever is the host by now.
   */
  private async startPassProblem(host: string): Promise<string | null> {
    const game = this.game;
    if (!game || game.d.practice || freeHosting(this.env) || !this.ownerAccountId) return null;
    const accounts = this.env.ACCOUNTS.getByName('global');
    for (const who of new Set([this.ownerAccountId, this.accountPlayers[host]])) {
      if (who && await accounts.claimHostPass(who, `${game.d.code}:${game.d.createdAt}`)) return null;
    }
    return NEEDS_PASS;
  }

  /** Everyone's steps, a batch to a row, because writes are what the free plan has least of. */
  private makeTrail(startedAt: number) {
    const { sql } = this.ctx.storage;
    sql.exec('CREATE TABLE IF NOT EXISTS trail (steps TEXT)');
    // Games begun before the last update kept a row for each step.
    if (!sql.exec("SELECT name FROM sqlite_master WHERE name = 'track'").toArray().length) return;
    const old = sql.exec<{ player: string; at: number; lat: number; lng: number }>('SELECT player, at, lat, lng FROM track ORDER BY at').toArray();
    const steps = old.map((r): Step => [r.player, r.at - startedAt, r.lat, r.lng]);
    while (steps.length) this.addToTrail(steps.splice(0, 5000));
    sql.exec('DROP TABLE track');
  }

  private addToTrail(steps: Step[]) {
    this.parts++;
    this.ctx.storage.sql.exec('INSERT INTO trail VALUES (?)', JSON.stringify(steps));
  }

  info(): GameInfo | null {
    const d = this.game?.d;
    if (!d) return null;
    const { phase, practice, players } = d;
    return {
      phase, practice,
      indoors: d.settings.indoors,
      host: players.find((p) => p.id === d.hostId)?.name ?? '',
      players: players.length,
      full: players.length >= MAX_PLAYERS,
      ago: phase === 'lobby' ? 0 : Date.now() - d.startedAt,
      meetAt: d.meetAt,
    };
  }

  /** For somebody's calendar, if this game was planned for later. `origin` is the address they use. */
  calendar(origin: string): string | null {
    const d = this.game?.d;
    if (!d?.meetAt) return null;
    const { code, meetAt, createdAt, settings, hostId, players } = d;
    return calendarFile({
      code, at: meetAt, made: createdAt,
      host: players.find((p) => p.id === hostId)?.name ?? '',
      lasts: settings.headStart * 1000 + settings.duration * 60_000,
      link: `${origin}/${code}`,
    }, Date.now());
  }

  /** Used by the native apps while backgrounded, when their WebSocket may be asleep. */
  async locate(token: string, loc: unknown): Promise<boolean> {
    const p = token && this.game?.d.players.find((q) => q.token === token);
    if (!p) return false;
    const { lat, lng, acc, heard } = (loc ?? {}) as { lat: number; lng: number; acc: number; heard?: [string, number][] };
    this.apply(() => {
      this.game!.handle(p.id, { t: 'loc', lat, lng, acc }, Date.now());
      if (heard) this.game!.handle(p.id, { t: 'heard', heard }, Date.now());
    });
    return true;
  }

  /** Everything somebody has to say and to know in one request, when they cannot keep a line open. */
  async letter(token: string, letter: unknown): Promise<Answer | null> {
    const p = token && this.game?.d.players.find((q) => q.token === token);
    if (!p) return null;
    const now = Date.now();
    const { loc, heard, steps, sent, since } = (letter ?? {}) as Letter;
    const problems: string[] = [];
    const turnedDown = (why: string) => void problems.push(why);
    this.game!.heardFrom(p, now);
    if (loc) this.apply(() => this.game!.handle(p.id, { t: 'loc', lat: loc.lat, lng: loc.lng, acc: loc.acc }, now));
    if (heard) this.apply(() => this.game!.handle(p.id, { t: 'heard', heard }, now));
    const kept = Array.isArray(steps) && steps.length ? this.fillIn(p.id, steps, now) : undefined;
    for (const m of Array.isArray(sent) ? sent.slice(0, LETTER_PART) : []) {
      if (m && typeof m === 'object') await this.act(p.id, m, now, turnedDown);
    }
    const { game } = this;
    // The game can have ended meanwhile, or they have left it with this.
    const me = game?.player(p.id);
    if (!game || me?.token !== token) return null;
    return { state: game.viewFor(me, now), lines: linesSince(game.linesFor(me), since), got: me.got ?? 0, kept, problems };
  }

  /** For someone who left with no signal, and whose phone can only say so later. */
  async leave(token: string): Promise<boolean> {
    const p = token && this.game?.d.players.find((q) => q.token === token);
    if (!p) return false;
    this.apply(() => this.game!.handle(p.id, { t: 'leave' }, Date.now()));
    this.seeOut(p.id, 'gone');
    return true;
  }

  async fetch(request: Request): Promise<Response> {
    const { 0: client, 1: server } = new WebSocketPair();
    server.serializeAttachment({ accountId: request.headers.get('x-skiddadle-account') });
    this.ctx.acceptWebSocket(server);
    if (!this.game) {
      this.send(server, { t: 'bye', why: 'gone' });
      server.close(4004, 'gone');
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (!this.game) return ws.close(4004, 'gone');
    if ((typeof raw === 'string' ? raw.length : raw.byteLength) > MAX_MESSAGE) return ws.close(1009, 'too big');
    if (typeof raw !== 'string') return this.passOn(ws, raw);
    if (this.flooding(ws)) return;
    let m: Sent;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (!m || typeof m !== 'object') return;

    const now = Date.now();
    const id = this.idOf(ws);
    if (!id) return this.greet(ws, m, now);

    if (m.t === 'replay') {
      const p = this.game.player(id);
      const replay = p && this.game.insider(p) && this.replay();
      if (replay) this.send(ws, { t: 'replay', replay });
      return;
    }
    if (m.t === 'trail') {
      const until = this.fillIn(id, m.steps, now, ws);
      if (until !== undefined) this.send(ws, { t: 'kept', until });
      return;
    }
    if (m.t === 'line') return void (m.weak === true ? this.weak.add(ws) : this.weak.delete(ws));
    if (m.t === 'talk') return this.apply(() => (m.on === true ? this.startTalk(ws, id, m.to) : this.endTalk(id)), ws);
    await this.act(id, m, now, ws);
    if (Number.isSafeInteger(m.n)) this.send(ws, { t: 'got', n: m.n! });

    // Everyone else can wait a moment, but the next tap goes on from what this one did.
    const p = this.game?.player(id);
    if (p && this.game!.dirty && m.t !== 'loc' && m.t !== 'leave') this.show(ws, p, now);
  }

  /** One thing somebody did, whichever way it got here. */
  private async act(id: string, m: Sent, now: number, back: Back) {
    const who = this.game?.player(id);
    if (!this.game || !who) return;
    if (Number.isSafeInteger(m.n)) {
      // It is here already, and only the answer never got there.
      if (m.n! <= (who.got ?? 0)) return;
      who.got = m.n;
    }
    if (m.t === 'start' && this.game.d.hostId === id && this.game.d.phase === 'lobby' && !this.game.startBlocker(now)) {
      const passProblem = await this.startPassProblem(id);
      if (passProblem) {
        if (this.game) this.apply(() => this.game!.goesToPay(now));
        return this.refuse(back, passProblem);
      }
      if (!this.game) return;
    }
    // The next round clears this one away, so it has to be in the accounts by then. Nobody has to wait for that to work.
    if (m.t === 'again' && this.game.d.hostId === id) {
      await this.archiveFinished().catch(() => {});
      if (!this.game) return;
    }
    this.apply(() => this.game!.handle(id, m, now), back);

    const target = m.t === 'leave' ? id : m.t === 'kick' ? m.id : null;
    if (target && !this.game.player(target)?.online) this.seeOut(target, m.t === 'kick' ? 'kicked' : 'gone');
  }

  /**
   * Someone is back who had no signal for a while. If the game is over by now, everyone's replay is missing a piece,
   * and gets only that: with fifty players the whole of it can be a megabyte.
   * Says up to when the steps were that have arrived.
   */
  private fillIn(id: string, steps: Track, now: number, back?: Back): number | undefined {
    let used = 0;
    this.apply(() => void (used = this.game!.fillIn(id, steps, now)), back);
    if (used) this.passOnSteps(id);
    const until = Array.isArray(steps) ? Number(steps.at(-1)?.[0]) : NaN;
    return Number.isFinite(until) ? until : undefined;
  }

  private passOnSteps(id: string) {
    this.patched = true;
    this.saveSoon();
    const track = this.replay()?.tracks[id];
    if (!track) return;
    const raw = JSON.stringify({ t: 'route', id, track } satisfies ServerMsg);
    for (const [socket, owner] of this.sockets()) {
      const p = this.game!.player(owner);
      if (p && this.game!.insider(p)) this.push(socket, raw);
    }
  }

  private replay(): Replay | null {
    const game = this.game!;
    const { phase, plan } = game.d;
    const { indoors } = game.d.settings;
    return phase === 'ended' && (plan || indoors) ? { tracks: this.tracks(), freed: game.freed(), late: game.late(), log: game.log(), turns: game.turns(), plan } : null;
  }

  /** Closes whatever is still open to someone who is no longer in the game. */
  private seeOut(id: string, why: 'kicked' | 'gone') {
    for (const [socket, owner] of this.sockets()) {
      if (owner !== id) continue;
      this.send(socket, { t: 'bye', why });
      socket.serializeAttachment(null);
      socket.close(4001, 'left');
    }
  }

  private flooding(ws: WebSocket): boolean {
    const second = Math.floor(Date.now() / 1000);
    const rate = this.rates.get(ws);
    if (rate?.second === second) return ++rate.count > MAX_RATE;
    this.rates.set(ws, { second, count: 1 });
    return false;
  }

  private async greet(ws: WebSocket, m: ClientMsg, now: number) {
    const game = this.game!;
    const accountId = (ws.deserializeAttachment() as { accountId?: string | null } | null)?.accountId ?? null;
    if (m.t === 'resume') {
      const known = () => game.d.players.find((q) => !q.bot && q.token === m.token);
      if (!known()) this.apply(() => void game.comeBack(m.token, now), ws);
      const p = known();
      if (!p) {
        this.send(ws, { t: 'bye', why: 'gone' });
        return ws.close(4004, 'gone');
      }
      // The same player on a second tab or device: newest wins.
      for (const [old, id] of this.sockets()) {
        if (id !== p.id) continue;
        old.serializeAttachment(null);
        this.send(old, { t: 'bye', why: 'replaced' });
        old.close(4000, 'replaced');
      }
      this.endTalk(p.id);
      if (accountId && !this.accountPlayers[p.id]) this.hasAccount(p.id, accountId);
      if (accountId) this.ctx.waitUntil(this.inTurn(() => this.saveLate(p.id)).catch(() => {}));
      ws.serializeAttachment({ id: p.id, accountId: this.accountPlayers[p.id] ?? null });
      this.send(ws, { t: 'welcome', id: p.id, token: p.token, got: p.got ?? 0 });
      this.sendLines(ws, p, m.since);
      this.apply(() => {
        game.setOnline(p.id, true, now);
        game.dirty = true;
      }, ws);
    } else if (m.t === 'join') {
      this.apply(() => {
        const p = (accountId && game.backAs(m.name, (id) => this.accountPlayers[id] === accountId, now)) || game.join(m.name, m.hostKey, now);
        if (accountId) this.hasAccount(p.id, accountId);
        ws.serializeAttachment({ id: p.id, accountId: accountId });
        this.send(ws, { t: 'welcome', id: p.id, token: p.token });
        this.sendLines(ws, p);
      }, ws);
    }
  }

  /** Somebody new turned out to be who was here before. Their phone takes that from the same message as when it comes back. */
  private goOnAs(id: string, was: string) {
    const p = this.game!.player(was);
    if (!p) return;
    this.endTalk(id);
    const accountId = this.accountPlayers[id];
    if (accountId && !this.accountPlayers[was]) this.hasAccount(was, accountId);
    for (const [ws, owner] of this.sockets()) {
      if (owner !== id) continue;
      ws.serializeAttachment({ id: was, accountId: this.accountPlayers[was] ?? null });
      this.send(ws, { t: 'welcome', id: was, token: p.token, got: p.got ?? 0 });
      this.sendLines(ws, p);
    }
  }

  private hasAccount(id: string, accountId: string) {
    this.accountPlayers[id] = accountId;
    this.game!.holders.add(id);
    this.ctx.waitUntil(this.ctx.storage.put('accountPlayers', this.accountPlayers));
  }

  private sendLines(ws: WebSocket, p: Player, since?: number) {
    const lines = linesSince(this.game!.linesFor(p), since);
    const said = lines.filter((l) => l.said);
    this.send(ws, { t: 'lines', lines: lines.filter((l) => !l.said) });
    if (said.length) this.send(ws, { t: 'said', lines: said });
  }

  // ---- talking ---------------------------------------------------------------

  private startTalk(ws: WebSocket, id: string, to: Channel) {
    const p = this.game!.player(id);
    if (!p) return;
    this.endTalk(id);
    let barred = to === 'team' || to === 'all' ? this.game!.barred(p, to) : 'You cannot talk there.';
    if (!barred && !this.spendSound(ws, START_COST)) barred = 'Wait a moment before you talk again.';
    if (barred) {
      // Their phone takes it that they are talking unless it hears otherwise.
      this.sayTalk(ws, id, { n: 0, to }, false);
      throw new Refused(barred);
    }
    const taken = new Set([...this.talks.values()].map((t) => t.n));
    let n = 0;
    while (taken.has(n)) n++;
    const timer = setTimeout(() => this.endTalk(id, true), VOICE.longest);
    const talk: Talk = { ws, to, n, role: this.game!.side(p), told: new Set(), timer, notes: null };
    this.talks.set(id, talk);
    this.listeners(id, talk);
  }

  /** `cut` when it was not their own doing, so their phone needs telling too. */
  private endTalk(id: string, cut = false) {
    const talk = this.talks.get(id);
    if (!talk) return;
    clearTimeout(talk.timer);
    this.talks.delete(id);
    talk.notes?.scribe.end();
    for (const ws of cut ? [...talk.told, talk.ws] : talk.told) this.sayTalk(ws, id, talk, false);
  }

  private sayTalk(ws: WebSocket, id: string, { n, to }: Pick<Talk, 'n' | 'to'>, on: boolean) {
    this.send(ws, { t: 'talk', id, n, to, on });
  }

  /** Cuts off anyone who may no longer say what they are saying to the people they are saying it to. */
  private checkTalks() {
    const game = this.game!;
    for (const [id, talk] of this.talks) {
      const p = game.player(id);
      if (!p?.online || game.barred(p, talk.to) || (talk.to === 'team' && game.side(p) !== talk.role)) this.endTalk(id, true);
    }
  }

  /** Who hears it at this moment. Anyone who has just begun to, or just stopped, is told so. */
  private listeners(id: string, talk: Talk): WebSocket[] {
    const game = this.game!;
    const p = game.player(id)!;
    const hear: WebSocket[] = [];
    for (const [ws, other] of this.sockets()) {
      const q = game.player(other);
      if (q && game.reaches(p, talk.to, q)) hear.push(ws);
    }
    for (const ws of hear) if (!talk.told.has(ws)) this.sayTalk(ws, id, talk, true);
    for (const ws of talk.told) if (!hear.includes(ws)) this.sayTalk(ws, id, talk, false);
    talk.told = new Set(hear);
    return hear;
  }

  /** Runs many times a second for each person talking, so it never touches the storage. */
  private passOn(ws: WebSocket, raw: ArrayBuffer) {
    const id = this.idOf(ws);
    const talk = id && this.talks.get(id);
    if (!talk) return;
    if (raw.byteLength < MIN_SOUND || raw.byteLength > VOICE.maxBytes || !this.spendSound(ws, 1)) return;
    const frame = new Uint8Array(raw.byteLength + 1);
    frame[0] = talk.n;
    frame.set(new Uint8Array(raw), 1);
    for (const to of this.listeners(id, talk)) if (!(to.bufferedAmount > BACKED_UP)) this.push(to, frame);
    if (this.env.AI && this.game!.d.settings.captions) this.takeNotes(this.env.AI, id, talk, frame.subarray(1));
  }

  /** Has it written down for the people who hear it. When those change, what was said to the ones before ends there. */
  private takeNotes(ai: Ai, id: string, talk: Talk, sound: Uint8Array) {
    const game = this.game!;
    const p = game.player(id)!;
    if (talk.notes && !game.sameEars(talk.notes.speech, p)) {
      talk.notes.scribe.end();
      talk.notes = null;
    }
    if (!talk.notes) {
      const speech = game.speech(p, talk.to, Date.now());
      // Friends mostly speak the same language, so the others are a fair guess for somebody who has said nothing yet.
      const speaker = this.speakers.get(id) ?? { language: [...this.speakers.values()].find((s) => s.language)?.language };
      this.speakers.set(id, speaker);
      const scribe = new Scribe(ai, game.d, speaker, game.d.players.map((q) => q.name), (words, over) => {
        // Nothing to add, or the game is gone by now.
        if (this.game === game && (words || speech.id)) this.apply(() => game.writeDown(speech, words, over));
      });
      talk.notes = { speech, scribe };
    }
    // Nobody has to read what nobody else could hear.
    if (talk.notes.speech.for.length > 1) talk.notes.scribe.hear(sound);
  }

  private spendSound(ws: WebSocket, cost: number): boolean {
    const now = Date.now();
    const was = this.sound.get(ws) ?? { left: SOUND_BURST, at: now };
    const left = Math.min(SOUND_BURST, was.left + ((now - was.at) / 1000) * SOUND_RATE);
    const ok = left >= cost;
    this.sound.set(ws, { left: ok ? left - cost : left, at: now });
    return ok;
  }

  async webSocketClose(ws: WebSocket) {
    this.dropped(ws);
  }

  async webSocketError(ws: WebSocket) {
    this.dropped(ws);
  }

  private dropped(ws: WebSocket) {
    const id = this.idOf(ws);
    if (!id || !this.game) return;
    ws.serializeAttachment(null);
    if (this.sockets().some(([, other]) => other === id)) return;
    this.apply(() => this.game!.setOnline(id, false, Date.now()));
  }

  async alarm() {
    this.alarmAt = 0;
    if (!this.game) return;
    if (Date.now() >= this.game.expiresAt()) {
      for (const ws of this.ctx.getWebSockets()) {
        this.send(ws, { t: 'bye', why: 'gone' });
        ws.close(4004, 'gone');
      }
      this.stop();
      for (const id of [...this.talks.keys()]) this.endTalk(id);
      this.game = null;
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return;
    }
    this.apply(() => this.game!.advance(Date.now()));
    if (!this.alarmAt) await this.save();
  }

  // ---- plumbing --------------------------------------------------------------

  /** Tells whoever asked why not. */
  private refuse(back: Back, msg: string) {
    if (typeof back === 'function') back(msg);
    else this.send(back, { t: 'error', msg });
  }

  /** Runs one change, then delivers whatever it caused. */
  private apply(change: () => void, back?: Back) {
    const game = this.game!;
    try {
      // The clock stops while nobody is here, so catch up first.
      if (!this.timer) game.advance(Date.now());
      change();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      if (back) this.refuse(back, e.message);
    }
    if (game.clearTracks) {
      game.clearTracks = false;
      this.ctx.storage.sql.exec('DELETE FROM trail');
      this.routes = null;
    }
    for (const { id, was } of game.returned.splice(0)) this.goOnAs(id, was);
    this.checkTalks();
    if (game.dirty || game.fresh.size || game.outbox.length || game.post.length) this.tellSoon();
    if (game.notices.length) this.ctx.waitUntil(this.notify(game.notices.splice(0)).catch((e) => console.error('No notifications went out.', e)));
    this.run();
  }

  /** To the browsers of those who asked for it. */
  private async notify(notices: Notice[]) {
    if (!this.env.ACCOUNTS) return;
    const keys = await this.env.ACCOUNTS.getByName('global').pushKeys();
    await Promise.all(notices.map(async (notice) => {
      // A service that is down costs this one message, and not the address.
      if (await sendNotice(keys, notice, Date.now()).catch(() => true)) return;
      const p = this.game?.player(notice.id);
      if (!p?.push || p.push.endpoint !== notice.to.endpoint) return;
      delete p.push;
      this.game!.dirty = true;
      this.tellSoon();
    }));
  }

  /** Full states are big, and one person tapping fast must not swamp everyone else's phone. */
  private tellSoon() {
    const wait = this.toldAt + TELL_GAP - Date.now();
    if (wait <= 0) this.tell();
    else this.telling ??= setTimeout(() => this.tell(), wait);
  }

  private tell() {
    if (this.telling) clearTimeout(this.telling);
    this.telling = null;
    const { game } = this;
    if (!game) return;
    const now = Date.now();
    this.toldAt = now;
    const { dirty, fresh } = game;
    const sockets = this.sockets();
    for (const [socket, id] of dirty || fresh.size ? sockets : []) {
      const p = game.player(id);
      if (!p || !(dirty || fresh.has(id))) continue;
      this.show(socket, p, now);
    }
    fresh.clear();
    game.dirty = false;
    const events = game.outbox.splice(0);
    const post = game.post.splice(0);
    const byId = new Map(sockets.map(([socket, id]) => [id, socket]));
    const say = (to: string, m: ServerMsg) => {
      const socket = byId.get(to);
      if (socket) this.send(socket, m);
    };
    for (const { to, line } of post) say(to, { t: line.said ? 'said' : 'lines', lines: [line] });
    for (const { to, event } of events) say(to, { t: 'event', e: event });
    // While a game is on it is saved every few seconds anyway, which is soon enough for a line.
    if (dirty || (post.length && !game.running)) this.saveSoon();
  }

  /**
   * Nothing goes out when nothing has changed that this player may know. An update that says nothing new still
   * says that something happened, and a hunter could tell from it that a runner used a power-up or left the zone.
   * For the same reason somebody who has only moved waits for the next tick, which comes at its own pace.
   */
  private show(ws: WebSocket, p: Player, now: number) {
    const view = this.game!.viewFor(p, now);
    const text = JSON.stringify({ ...view, now: 0, live: 0 });
    if (text === this.views.get(ws)) return;
    this.views.set(ws, text);
    this.shown.set(ws, JSON.stringify(view.live));
    this.send(ws, view);
  }

  private run() {
    if (!this.game?.running || this.empty) return this.stop();
    this.timer ??= setInterval(() => this.tick(), TICK);
  }

  private stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.countAwake();
  }

  private countAwake() {
    if (this.awake && this.env.ACCOUNTS) this.ctx.waitUntil(noteAwake(this.env, this.awake));
    this.awake = 0;
  }

  /** Friends often just close the page, and a clock nobody sees still uses up the day's allowance. */
  private get empty(): boolean {
    return Date.now() - this.game!.d.touchedAt > EMPTY_AFTER && !this.sockets().length;
  }

  private tick() {
    const game = this.game;
    if (!game?.running) return this.stop();
    if (++this.awake >= COUNT_EVERY) this.countAwake();
    const now = Date.now();
    this.apply(() => game.advance(now));
    this.ticks++;
    if (game.moved) {
      game.moved = false;
      for (const [socket, id] of this.sockets()) {
        const p = game.player(id);
        if (!p) continue;
        if (this.ticks % WEAK_TICKS && this.weak.has(socket)) {
          // They get it at the next turn, also if nobody takes another step.
          game.moved = true;
          continue;
        }
        // Hunters mostly have nobody to see, and every message wakes a phone's radio.
        const live = game.liveFor(p);
        const text = JSON.stringify(live);
        if (text === this.shown.get(socket)) continue;
        this.shown.set(socket, text);
        this.send(socket, { t: 'pos', now, live });
      }
    }
    if (now - this.savedAt >= SAVE_EVERY || !this.timer) this.ctx.waitUntil(this.save());
  }

  private saveSoon() {
    const wait = this.savedAt + SAVE_GAP - Date.now();
    if (wait <= 0) this.ctx.waitUntil(this.save());
    else this.saving ??= setTimeout(() => void this.save(), wait);
  }

  private async save() {
    if (this.saving) clearTimeout(this.saving);
    this.saving = null;
    const { game } = this;
    if (!game) return;
    const now = Date.now();
    this.savedAt = now;
    if (game.tracks.length) this.addToTrail(game.tracks.splice(0));
    // Moving the alarm is a write too, and one that comes early only sets the next.
    const wake = game.nextWake(now, this.empty);
    const move = this.alarmAt <= now || this.alarmAt > wake;
    if (move) this.alarmAt = wake;
    await this.ctx.storage.put('game', game.d);
    if (move) await this.ctx.storage.setAlarm(wake);
    if (game.d.phase === 'ended') await this.archiveFinished();
  }

  /** One after the other, as they look at what the one before has saved. */
  private inTurn(job: () => Promise<void>): Promise<void> {
    const done = this.saves.then(job);
    this.saves = done.catch(() => {});
    return done;
  }
  private archiveFinished = () => this.inTurn(() => this.archive());

  private async archive() {
    const game = this.game;
    if (!game || game.d.phase !== 'ended' || game.d.practice || !this.env.ACCOUNTS) return;
    // One game is many rounds, and each of them is a run.
    const runId = `${game.d.code}:${game.d.startedAt}`;
    const done = await this.ctx.storage.get('archived') === runId;
    const { patched } = this;
    if (done && !patched) return;
    this.patched = false;
    const day = new Date(game.d.endedAt).toISOString().slice(0, 10);
    const settings = game.d.settings;
    const modes = ['all games'];
    if (settings.teams) modes.push('teams');
    if (settings.objectives) modes.push('objectives');
    if (settings.compassOnly) modes.push('compass only');
    if (settings.questions) modes.push('questions');
    if (settings.indoors) modes.push('indoors', `indoors: ${settings.play}`);
    else if (settings.rescue) modes.push('rescue');
    if (settings.vip) modes.push('VIP');
    if (settings.infection) modes.push('infection');
    if (settings.autoCatch) modes.push('automatic catches');
    if (settings.swap) modes.push('sides change');
    if (settings.linger) modes.push('keep moving');
    if (settings.patchy) modes.push('poor signal');

    // All of it before anything is sent, because the next round may begin meanwhile.
    const people = game.d.players.filter((p) => !p.bot);
    const replay = this.replay();
    const anonymousIds = new Set(people.filter((p) => p.archiveConsent === false).map((p) => p.id));
    const keepers = people.filter((p) => Game.keeps(p));
    const runs = replay ? keepers.filter((p) => this.accountPlayers[p.id]).map((p) => ({
      accountId: this.accountPlayers[p.id], score: p.earned ?? p.points, ...prepareArchivedRun(game.viewFor(p, Date.now()), replay, anonymousIds),
    })) : [];

    // Guests may still make an account, and by then the next round may be on.
    const guests = replay ? keepers.filter((p) => !this.accountPlayers[p.id]).map((p) => p.id) : [];
    const last: LastRound | null = guests.length ? {
      runId, guests, d: game.d, anonymous: [...anonymousIds],
      replay: prepareArchivedRun(game.viewFor(people[0], Date.now()), replay!, anonymousIds).replay,
    } : null;

    const accounts = this.env.ACCOUNTS.getByName('global');
    // Those who do have an account get theirs, whatever becomes of this.
    const before = this.guests;
    this.guests = guests;
    if (last) await this.ctx.storage.put('lastRound', last).catch(() => void (this.guests = []));
    else if (before?.length !== 0) await this.ctx.storage.delete('lastRound');
    if (!done) await accounts.recordModes(runId, day, modes);
    for (const { accountId, score, state, replay } of runs) {
      if (done) await accounts.completeRun(runId, accountId, state, replay);
      else await accounts.recordRun(runId, accountId, state, replay, score);
    }
    await this.ctx.storage.put('archived', runId);
  }

  /** Somebody made an account after the round, so it goes in there after all. */
  private async saveLate(id: string) {
    // Phones come back all the time, and hardly any of them for this.
    if (this.guests && !this.guests.includes(id)) return;
    const last = await this.ctx.storage.get<LastRound>('lastRound');
    const accountId = this.accountPlayers[id];
    this.guests = last?.guests ?? [];
    if (!last?.guests.includes(id) || !accountId || !this.env.ACCOUNTS) return;
    const p = last.d.players.find((q) => q.id === id)!;
    const accounts = this.env.ACCOUNTS.getByName('global');
    // Somebody else may have deleted theirs meanwhile, and nobody gets to save them after that.
    const gone = new Set(await accounts.gone(Object.values(this.accountPlayers)));
    const anonymous = new Set([...last.anonymous, ...Object.keys(this.accountPlayers).filter((it) => gone.has(this.accountPlayers[it]))]);
    const { state, replay } = prepareArchivedRun(new Game(last.d).viewFor(p, last.d.endedAt), last.replay, anonymous);
    if (!await accounts.recordRun(last.runId, accountId, state, replay, p.earned ?? p.points)) return;
    this.guests = last.guests.filter((it) => it !== id);
    await this.ctx.storage.put('lastRound', { ...last, guests: this.guests });
    if (this.game) this.apply(() => this.game!.outbox.push({ to: id, event: { kind: 'saved' } }));
  }

  private idOf(ws: WebSocket): string | null {
    return (ws.deserializeAttachment() as { id: string } | null)?.id ?? null;
  }

  private sockets(): [WebSocket, string][] {
    return this.ctx.getWebSockets().flatMap((ws) => {
      const id = this.idOf(ws);
      return id && ws.readyState === WebSocket.OPEN ? [[ws, id] as [WebSocket, string]] : [];
    });
  }

  private send(ws: WebSocket, m: ServerMsg) {
    this.push(ws, JSON.stringify(m));
  }

  private push(ws: WebSocket, raw: string | Uint8Array) {
    try {
      ws.send(raw);
    } catch {
      // Already closing; webSocketClose will tidy up.
    }
  }

  /**
   * Where everyone has been. At the end of a game every phone asks for it at the same moment, and with fifty players and
   * three hours it takes an eighth of a second, so it is made once, until another step is added.
   */
  private tracks(): Record<string, Track> {
    const { tracks, d } = this.game!;
    const from = `${d.startedAt} ${this.parts} ${tracks.length}`;
    if (this.routes?.from !== from) this.routes = { from, all: this.gather() };
    return this.routes.all;
  }

  private gather(): Record<string, Track> {
    const all: Record<string, Track> = {};
    const { tracks, d } = this.game!;
    const add = ([id, at, lat, lng]: Step) => void (all[id] ??= []).push([d.startedAt + at, lat, lng]);
    for (const { steps } of this.ctx.storage.sql.exec<{ steps: string }>('SELECT steps FROM trail ORDER BY rowid')) {
      (JSON.parse(steps) as Step[]).forEach(add);
    }
    tracks.forEach(add);
    for (const [id, track] of Object.entries(all)) {
      // What a phone kept while it had no signal comes later, and some of it had got through after all.
      let last = -Infinity;
      const whole = track.sort((a, b) => a[0] - b[0]).filter(([at]) => at - last >= STEP_GAP && ((last = at), true));
      const every = Math.ceil(whole.length / 600);
      all[id] = every > 1 ? whole.filter((_, i) => i % every === 0 || i === whole.length - 1) : whole;
    }
    return all;
  }
}
