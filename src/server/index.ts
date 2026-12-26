import { DurableObject } from 'cloudflare:workers';
import {
  CODE_ALPHABET,
  CODE_LENGTH,
  type Channel,
  type ClientMsg,
  type Role,
  type ServerMsg,
  type Track,
  VOICE,
  isCode,
} from '../shared/protocol';
import { findPlaces } from './places';
import { Game, type GameData, type Player, Refused, type Step, randomId } from './game';

interface Env {
  GAMES: DurableObjectNamespace<GameRoom>;
  ASSETS: Fetcher;
  LIMITER: RateLimit;
  /** Looser: a whole school can share one address. Tight enough to make guessing codes hopeless. */
  DOOR: RateLimit;
}

/** Chat apps need whole addresses, and a game link should say which game it is. */
async function page(request: Request, env: Env, url: URL): Promise<Response> {
  const res = await env.ASSETS.fetch(request);
  if (request.method !== 'GET' || !res.headers.get('content-type')?.startsWith('text/html')) return res;
  const code = url.pathname.slice(1).toUpperCase();
  const title = isCode(code) ? `Join game ${code} on Skiddadle` : 'Skiddadle';
  return new HTMLRewriter()
    .on('meta[property="og:title"]', { element: (e) => void e.setAttribute('content', title) })
    .on('meta[property="og:image"]', { element: (e) => void e.setAttribute('content', `${url.origin}/preview.png`) })
    .transform(res);
}

/** Every home and phone on IPv6 has a block of addresses to pick from, so the block is what counts. */
function caller(ip: string): string {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [start, end = ''] = ip.split('::').map((s) => s.split(':').filter(Boolean));
  const gap = Array(Math.max(0, 8 - start.length - end.length)).fill('0');
  return [...start, ...gap, ...end].slice(0, 4).join(':');
}

async function tooMany(request: Request, limiter: RateLimit, what: string): Promise<boolean> {
  const from = request.headers.get('cf-connecting-ip');
  return !!from && !(await limiter.limit({ key: `${what}:${caller(from)}` })).success;
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

function newCode(): string {
  let code = '';
  while (code.length < CODE_LENGTH) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    // Reject the uneven tail so every letter is equally likely.
    if (byte < 256 - (256 % CODE_ALPHABET.length)) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  }
  return code;
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!path.startsWith('/api/')) return page(request, env, url);

    // A rough starting view for the map, before anyone is asked for GPS.
    if (path === '/api/where') {
      const lat = Number(request.cf?.latitude);
      const lng = Number(request.cf?.longitude);
      const known = request.cf?.latitude != null && Number.isFinite(lat) && Number.isFinite(lng);
      return json(known ? { lat, lng } : {});
    }

    if (path === '/api/places') {
      const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
      if (!q) return json({ places: [] });
      if (await tooMany(request, env.LIMITER, 'places')) return json({ error: 'Too many searches. Wait a minute.' }, 429);
      const lat = Number(url.searchParams.get('lat') ?? NaN);
      const lng = Number(url.searchParams.get('lng') ?? NaN);
      const near = Math.abs(lat) <= 85 && Math.abs(lng) <= 180 ? { lat, lng } : null;
      const places = await findPlaces(q, near);
      return places ? json({ places }) : json({ error: 'Search is not working right now.' }, 502);
    }

    if (path === '/api/games' && request.method === 'POST') {
      if (await tooMany(request, env.LIMITER, 'games')) return json({ error: 'Too many games. Wait a minute.' }, 429);
      const body = (await request.json().catch(() => ({}))) as { practice?: unknown };
      for (let i = 0; i < 5; i++) {
        const code = newCode();
        const hostKey = await env.GAMES.getByName(code).create(code, body?.practice === true);
        if (hostKey) return json({ code, hostKey }, 201);
      }
      return json({ error: 'Could not make a game. Try again.' }, 503);
    }

    const match = path.match(/^\/api\/games\/([A-Z]+)(?:\/(ws|loc|leave))?$/);
    if (match && isCode(match[1])) {
      if (match[2] !== 'loc' && (await tooMany(request, env.DOOR, 'door'))) return json({ error: 'Too many tries. Wait a minute.' }, 429);
      const room = env.GAMES.getByName(match[1]);
      if (match[2] === 'ws') {
        if (request.headers.get('upgrade') !== 'websocket') return json({ error: 'Expected a WebSocket.' }, 426);
        return room.fetch(request);
      }
      const token = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
      if (match[2] === 'leave' && request.method === 'POST') {
        return (await room.leave(token)) ? json({ ok: true }) : json({ error: 'Unknown player.' }, 401);
      }
      if (match[2] === 'loc' && request.method === 'POST') {
        const loc = await request.json().catch(() => null);
        return (await room.locate(token, loc)) ? json({ ok: true }) : json({ error: 'Unknown player.' }, 401);
      }
      if (!match[2] && request.method === 'GET') {
        const info = await room.info();
        return info ? json(info) : json({ error: 'No game with that code.' }, 404);
      }
    }
    return json({ error: 'Not found.' }, 404);
  },
} satisfies ExportedHandler<Env>;

const TICK = 1000;
const SAVE_EVERY = 10_000;
/** Changes closer together than this share one write, and one message to each phone. */
const SAVE_GAP = 1000;
const TELL_GAP = 200;
/** With nobody connected and nothing heard for this long, the clock stops until somebody is back. */
const EMPTY_AFTER = 60_000;
const MAX_MESSAGE = 8192;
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
}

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
  private rates = new WeakMap<WebSocket, { second: number; count: number }>();
  /** By player. */
  private talks = new Map<string, Talk>();
  private sound = new WeakMap<WebSocket, { left: number; at: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get<GameData>('game');
      if (!saved) return;
      this.game = new Game(saved);
      this.makeTrail(saved.startedAt);
      // Sockets survive hibernation but not a crash, so trust them over the saved flags.
      const open = new Set(this.sockets().map(([, id]) => id));
      for (const p of saved.players) if (!p.bot) this.game.setOnline(p.id, open.has(p.id), Date.now());
      this.run();
    });
  }

  async create(code: string, practice: boolean): Promise<string | null> {
    if (this.game) return null;
    const hostKey = randomId(24);
    this.makeTrail(0);
    this.game = new Game(Game.create(code, hostKey, practice, Date.now()));
    await this.save();
    return hostKey;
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
    this.ctx.storage.sql.exec('INSERT INTO trail VALUES (?)', JSON.stringify(steps));
  }

  info() {
    const d = this.game?.d;
    return d ? { code: d.code, phase: d.phase, players: d.players.length, practice: d.practice } : null;
  }

  /** Used by the native apps while backgrounded, when their WebSocket may be asleep. */
  async locate(token: string, loc: unknown): Promise<boolean> {
    const p = token && this.game?.d.players.find((q) => q.token === token);
    if (!p) return false;
    const { lat, lng, acc } = (loc ?? {}) as { lat: number; lng: number; acc: number };
    this.apply(() => this.game!.handle(p.id, { t: 'loc', lat, lng, acc }, Date.now()));
    return true;
  }

  /** For someone who left with no signal, and whose phone can only say so later. */
  async leave(token: string): Promise<boolean> {
    const p = token && this.game?.d.players.find((q) => q.token === token);
    if (!p) return false;
    this.apply(() => this.game!.handle(p.id, { t: 'leave' }, Date.now()));
    this.seeOut(p.id, 'gone');
    return true;
  }

  async fetch(): Promise<Response> {
    const { 0: client, 1: server } = new WebSocketPair();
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
    let m: ClientMsg;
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
      const { phase, plan } = this.game.d;
      const p = this.game.player(id);
      if (phase === 'ended' && plan && p && this.game.tookPart(p)) this.send(ws, { t: 'replay', replay: { tracks: this.tracks(), freed: this.game.freed(), plan } });
      return;
    }
    if (m.t === 'talk') return this.apply(() => (m.on === true ? this.startTalk(ws, id, m.to) : this.endTalk(id)), ws);
    this.apply(() => this.game!.handle(id, m, now), ws);

    const target = m.t === 'leave' ? id : m.t === 'kick' ? m.id : null;
    if (target && !this.game.player(target)?.online) this.seeOut(target, m.t === 'kick' ? 'kicked' : 'gone');

    // Everyone else can wait a moment, but the next tap goes on from what this one did.
    const p = this.game.player(id);
    if (p && this.game.dirty && m.t !== 'loc' && m.t !== 'leave') this.show(ws, p, now);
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

  private greet(ws: WebSocket, m: ClientMsg, now: number) {
    const game = this.game!;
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
      ws.serializeAttachment({ id: p.id });
      this.send(ws, { t: 'welcome', id: p.id, token: p.token });
      this.send(ws, { t: 'lines', lines: game.linesFor(p) });
      this.apply(() => {
        game.setOnline(p.id, true, now);
        game.dirty = true;
      }, ws);
    } else if (m.t === 'join') {
      this.apply(() => {
        const p = game.join(m.name, m.hostKey, now);
        ws.serializeAttachment({ id: p.id });
        this.send(ws, { t: 'welcome', id: p.id, token: p.token });
        this.send(ws, { t: 'lines', lines: game.linesFor(p) });
      }, ws);
    }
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
    const talk: Talk = { ws, to, n, role: this.game!.side(p), told: new Set(), timer };
    this.talks.set(id, talk);
    this.listeners(id, talk);
  }

  /** `cut` when it was not their own doing, so their phone needs telling too. */
  private endTalk(id: string, cut = false) {
    const talk = this.talks.get(id);
    if (!talk) return;
    clearTimeout(talk.timer);
    this.talks.delete(id);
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

  /** Runs many times a second for each person talking, so it touches nothing but sockets. */
  private passOn(ws: WebSocket, raw: ArrayBuffer) {
    const id = this.idOf(ws);
    const talk = id && this.talks.get(id);
    if (!talk) return;
    if (raw.byteLength < MIN_SOUND || raw.byteLength > VOICE.maxBytes || !this.spendSound(ws, 1)) return;
    const frame = new Uint8Array(raw.byteLength + 1);
    frame[0] = talk.n;
    frame.set(new Uint8Array(raw), 1);
    for (const to of this.listeners(id, talk)) if (!(to.bufferedAmount > BACKED_UP)) this.push(to, frame);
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

  /** Runs one change, then delivers whatever it caused. */
  private apply(change: () => void, ws?: WebSocket) {
    const game = this.game!;
    try {
      // The clock stops while nobody is here, so catch up first.
      if (!this.timer) game.advance(Date.now());
      change();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      if (ws) this.send(ws, { t: 'error', msg: e.message });
    }
    if (game.clearTracks) {
      game.clearTracks = false;
      this.ctx.storage.sql.exec('DELETE FROM trail');
    }
    this.checkTalks();
    if (game.dirty || game.fresh.size || game.outbox.length || game.post.length) this.tellSoon();
    this.run();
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
    for (const { to, line } of post) say(to, { t: 'lines', lines: [line] });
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
  }

  /** Friends often just close the page, and a clock nobody sees still uses up the day's allowance. */
  private get empty(): boolean {
    return Date.now() - this.game!.d.touchedAt > EMPTY_AFTER && !this.sockets().length;
  }

  private tick() {
    const game = this.game;
    if (!game?.running) return this.stop();
    const now = Date.now();
    this.apply(() => game.advance(now));
    if (game.moved) {
      game.moved = false;
      for (const [socket, id] of this.sockets()) {
        const p = game.player(id);
        if (!p) continue;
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

  private tracks(): Record<string, Track> {
    const all: Record<string, Track> = {};
    const { tracks, d } = this.game!;
    const add = ([id, at, lat, lng]: Step) => void (all[id] ??= []).push([d.startedAt + at, lat, lng]);
    for (const { steps } of this.ctx.storage.sql.exec<{ steps: string }>('SELECT steps FROM trail ORDER BY rowid')) {
      (JSON.parse(steps) as Step[]).forEach(add);
    }
    tracks.forEach(add);
    for (const [id, track] of Object.entries(all)) {
      const every = Math.ceil(track.length / 600);
      if (every > 1) all[id] = track.filter((_, i) => i % every === 0 || i === track.length - 1);
    }
    return all;
  }
}
