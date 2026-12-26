import { DurableObject } from 'cloudflare:workers';
import {
  CODE_ALPHABET,
  CODE_LENGTH,
  type ClientMsg,
  type ServerMsg,
  type Track,
  isCode,
} from '../shared/protocol';
import { findPlaces } from './places';
import { Game, type GameData, Refused, randomId } from './game';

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

    const match = path.match(/^\/api\/games\/([A-Z]+)(?:\/(ws|loc))?$/);
    if (match && isCode(match[1])) {
      if (match[2] !== 'loc' && (await tooMany(request, env.DOOR, 'door'))) return json({ error: 'Too many tries. Wait a minute.' }, 429);
      const room = env.GAMES.getByName(match[1]);
      if (match[2] === 'ws') {
        if (request.headers.get('upgrade') !== 'websocket') return json({ error: 'Expected a WebSocket.' }, 426);
        return room.fetch(request);
      }
      if (match[2] === 'loc' && request.method === 'POST') {
        const token = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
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
const MAX_MESSAGE = 8192;
/** Per connection, per second. Far more than the app ever sends. */
const MAX_RATE = 30;

/** One of these per game code. Holds the sockets, the clock and the storage. */
export class GameRoom extends DurableObject<Env> {
  private game: Game | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private savedAt = 0;
  private moved = false;
  private rates = new WeakMap<WebSocket, { second: number; count: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get<GameData>('game');
      if (!saved) return;
      this.game = new Game(saved);
      // Sockets survive hibernation but not a crash, so trust them over the saved flags.
      const open = new Set(this.sockets().map(([, id]) => id));
      for (const p of saved.players) if (!p.bot) this.game.setOnline(p.id, open.has(p.id), Date.now());
      this.run();
    });
  }

  async create(code: string, practice: boolean): Promise<string | null> {
    if (this.game) return null;
    const hostKey = randomId(24);
    this.ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS track (player TEXT, at INTEGER, lat REAL, lng REAL)',
    );
    this.game = new Game(Game.create(code, hostKey, practice, Date.now()));
    await this.save();
    return hostKey;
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
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE) return ws.close(1009, 'too big');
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
      if (phase === 'ended' && plan && p && this.game.tookPart(p)) this.send(ws, { t: 'replay', replay: { tracks: this.tracks(), plan } });
      return;
    }
    this.apply(() => this.game!.handle(id, m, now), ws);

    const target = m.t === 'leave' ? id : m.t === 'kick' ? m.id : null;
    if (target && !this.game.player(target)?.online) {
      for (const [socket, owner] of this.sockets()) {
        if (owner !== target) continue;
        this.send(socket, { t: 'bye', why: m.t === 'kick' ? 'kicked' : 'gone' });
        socket.serializeAttachment(null);
        socket.close(4001, 'left');
      }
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
      ws.serializeAttachment({ id: p.id });
      this.send(ws, { t: 'welcome', id: p.id, token: p.token });
      this.apply(() => {
        game.setOnline(p.id, true, now);
        game.dirty = true;
      }, ws);
    } else if (m.t === 'join') {
      this.apply(() => {
        const p = game.join(m.name, m.hostKey, now);
        ws.serializeAttachment({ id: p.id });
        this.send(ws, { t: 'welcome', id: p.id, token: p.token });
      }, ws);
    }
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
    if (!this.game) return;
    if (Date.now() >= this.game.expiresAt()) {
      for (const ws of this.ctx.getWebSockets()) {
        this.send(ws, { t: 'bye', why: 'gone' });
        ws.close(4004, 'gone');
      }
      this.stop();
      this.game = null;
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return;
    }
    this.apply(() => this.game!.advance(Date.now()));
    await this.save();
  }

  // ---- plumbing --------------------------------------------------------------

  /** Runs one change, then delivers whatever it caused. */
  private apply(change: () => void, ws?: WebSocket) {
    const game = this.game!;
    try {
      change();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      if (ws) this.send(ws, { t: 'error', msg: e.message });
      return;
    }
    if (game.clearTracks) {
      game.clearTracks = false;
      this.ctx.storage.sql.exec('DELETE FROM track');
    }
    if (game.shiftTracks) {
      this.ctx.storage.sql.exec('UPDATE track SET at = at + ?', game.shiftTracks);
      game.shiftTracks = 0;
    }
    for (const k of game.tracks.splice(0)) {
      this.ctx.storage.sql.exec('INSERT INTO track VALUES (?, ?, ?, ?)', k.id, k.at, k.lat, k.lng);
    }
    const events = game.outbox.splice(0);
    if (game.dirty) {
      game.dirty = false;
      this.moved = false;
      const now = Date.now();
      for (const [socket, id] of this.sockets()) {
        const p = game.player(id);
        if (p) this.send(socket, game.viewFor(p, now));
      }
      this.ctx.waitUntil(this.save());
    } else {
      this.moved = true;
    }
    if (events.length) {
      const byId = new Map(this.sockets().map(([socket, id]) => [id, socket]));
      for (const { to, event } of events) {
        const socket = byId.get(to);
        if (socket) this.send(socket, { t: 'event', e: event });
      }
    }
    this.run();
  }

  private run() {
    if (!this.game?.running) return this.stop();
    this.timer ??= setInterval(() => this.tick(), TICK);
  }

  private stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private tick() {
    const game = this.game;
    if (!game?.running) return this.stop();
    const now = Date.now();
    const pending = this.moved;
    this.apply(() => game.advance(now));
    if (pending || game.d.practice) {
      this.moved = false;
      for (const [socket, id] of this.sockets()) {
        const p = game.player(id);
        if (p) this.send(socket, { t: 'pos', now, live: game.liveFor(p) });
      }
    }
    if (now - this.savedAt > SAVE_EVERY) this.ctx.waitUntil(this.save());
  }

  private async save() {
    if (!this.game) return;
    const now = Date.now();
    this.savedAt = now;
    await this.ctx.storage.put('game', this.game.d);
    await this.ctx.storage.setAlarm(this.game.nextWake(now));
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
    try {
      ws.send(JSON.stringify(m));
    } catch {
      // Already closing; webSocketClose will tidy up.
    }
  }

  private tracks(): Record<string, Track> {
    const all: Record<string, Track> = {};
    for (const r of this.ctx.storage.sql.exec<{ player: string; at: number; lat: number; lng: number }>(
      'SELECT player, at, lat, lng FROM track ORDER BY at',
    )) {
      (all[r.player] ??= []).push([r.at, r.lat, r.lng]);
    }
    for (const [id, track] of Object.entries(all)) {
      const every = Math.ceil(track.length / 600);
      if (every > 1) all[id] = track.filter((_, i) => i % every === 0 || i === track.length - 1);
    }
    return all;
  }
}
