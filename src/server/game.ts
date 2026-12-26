import { type LatLng, bearing, distance, offset } from '../shared/geo';
import {
  BOT_TAG_RANGE,
  type CatchHow,
  type Channel,
  type ClientMsg,
  DROP_RANGE,
  type Drop,
  type Floor,
  type Freed,
  type GameEvent,
  type Gps,
  LINES_KEPT,
  LINE_LENGTH,
  type Lead,
  type Line,
  type LivePositions,
  MAX_PLAYERS,
  type Mark,
  NAME_LENGTH,
  OBJECTIVES_OPEN,
  OBJECTIVE_HOLD,
  OBJECTIVE_RANGE,
  type Objectives,
  POINTS,
  type Pause,
  type Phase,
  type Pin,
  type Ping,
  type PublicPlayer,
  RESCUE_HOLD,
  RESCUE_RANGE,
  RESCUE_SAFE,
  type Role,
  SAYINGS,
  type Saying,
  type Side,
  type StateMsg,
  type Waiting,
} from '../shared/protocol';
import { DEFAULTS, type Settings, huntersFor, mergeSettings, objectivesFor, rescueOn } from '../shared/settings';
import {
  type Zone,
  type ZonePlan,
  checkZone,
  edgeDistance,
  insideBase,
  insideZone,
  planZone,
  zoneStateAt,
} from '../shared/zone';

const PING_HISTORY = 5;
const LOST_AFTER = 60_000;
const HOST_GRACE = 90_000;
const KEEP_RESULTS = 6 * 3600_000;
const KEEP_IDLE = 24 * 3600_000;
const TAG_TRIES = 5;
const TAG_LOCK = 30_000;
const SAY_EVERY = 1500;
const MARK_LASTS = 180_000;
/** Five lines at once is fine. After that, one every two seconds. */
const WRITE_EVERY = 2000;
const WRITE_BURST = 5 * WRITE_EVERY;
/** The host hears about the same person asking no more often than this. */
const ASK_EVERY = 10_000;
/** Phones that stand still repeat themselves every 20 seconds, and one that went quiet is not holding anything. */
const HOLD_FRESH = 30_000;
/** Runners hear that the same rescue has begun no more often than this. */
const FREEING_EVERY = 30_000;
const FREED_KEPT = 200;
/** A game nobody comes back to should not wait for ever. */
const PAUSE_LIMIT = 3600_000;

interface Fix extends LatLng {
  acc: number;
  at: number;
}

export interface Player {
  id: string;
  token: string;
  name: string;
  pin: Pin;
  role: Role;
  startRole: Role;
  online: boolean;
  offlineAt: number;
  gps: Gps;
  bot: boolean;
  fix: Fix | null;
  /** Last point counted towards distance, so GPS jitter does not add up. */
  anchor: LatLng | null;
  trackedAt: number;
  distance: number;
  catches: number;
  caughtAt: number | null;
  caughtBy: string | null;
  caughtHow: CatchHow | null;
  tag: string;
  powerups: { ghost: number; decoy: number; scan: number };
  armed: 'ghost' | 'decoy' | null;
  decoyAt: LatLng | null;
  pings: Ping[];
  outsideSince: number | null;
  exposed: boolean;
  misses: number;
  lockedUntil: number;
  saidAt: number;
  mark: Mark | null;
  /** Bots only. */
  target: LatLng | null;
  points: number;
  /** Rounds started as a hunter, so that everyone gets a turn. */
  hunts: number;
  /** Chose to go, or was removed, rather than just losing signal. */
  left?: boolean;
  /** Nothing heard of where they are for a while. */
  lost?: boolean;
  /** Hunters in a compass-only game. */
  lead: Lead | null;
  /** Objectives they were there for. */
  took: number;
  wroteAt: number;
  askedAt: number;
  /** Caught, but not for good. `held` is in milliseconds, and `spot` is null until some phone knows where. */
  wait: { spot: LatLng | null; held: number; toldAt: number } | null;
  safeUntil: number;
  /** Runners they were there to set free. */
  rescues: number;
}

/** `held` is in milliseconds here. */
interface Spot extends LatLng {
  id: number;
  until: number;
  held: number;
}

/** A line, and who it was meant for when it was written. Null is everyone, later arrivals too. */
type Kept = Line & { for: string[] | null };

/** What is kept of someone whose phone was asleep when the next round was set up. */
type Away = Pick<Player, 'id' | 'token' | 'name' | 'points' | 'hunts'>;

export interface GameData {
  code: string;
  hostKey: string;
  practice: boolean;
  phase: Phase;
  settings: Settings;
  zone: Zone | null;
  plan: ZonePlan | null;
  hostId: string;
  players: Player[];
  createdAt: number;
  touchedAt: number;
  startedAt: number;
  hideUntil: number;
  endsAt: number;
  endedAt: number;
  nextPing: number;
  drop: Drop | null;
  nextDrop: number;
  /** Last zone stage announced, and last one announced as closing. */
  stageSeen: number;
  closingSeen: number;
  winner: Side | null;
  tickedAt: number;
  pause: Pause | null;
  rounds: number;
  away: Away[];
  objectives: { total: number; taken: number; made: number; open: Spot[] } | null;
  floor: Floor;
  lines: Kept[];
  lineId: number;
  /** Timed from the start of the round, like the routes. */
  freed: Freed[];
}

export interface Outgoing {
  to: string;
  event: GameEvent;
}

/** A point for the replay. Timed from the start of the round, so a pause never has to move it. */
export type Step = [id: string, at: number, lat: number, lng: number];

export class Refused extends Error {}

const BOT_NAMES = ['Pixel', 'Biscuit', 'Comet', 'Noodle', 'Ziggy', 'Pepper', 'Turbo', 'Waffles'];

/**
 * The whole game, with no I/O. The Durable Object feeds it messages and time,
 * then sends whatever `outbox`, `tracks` and `viewFor` say.
 */
export class Game {
  outbox: Outgoing[] = [];
  /** Lines just written, for the people they are for. */
  post: { to: string; line: Line }[] = [];
  /** Players who need a fresh state when nobody else does. */
  fresh = new Set<string>();
  tracks: Step[] = [];
  /** Something beyond live positions changed, so everyone needs a fresh state. */
  dirty = false;
  /** Somebody is not where they were. */
  moved = false;
  clearTracks = false;

  constructor(
    public d: GameData,
    private random: () => number = Math.random,
  ) {
    // A game saved by an older version carries on under the rules it started with.
    if (d.nextDrop === undefined) {
      d.drop = null;
      d.nextDrop = 0;
      d.settings = { ...DEFAULTS, ...(d.settings as Partial<Settings>), drops: !this.running };
      for (const p of d.players) p.saidAt = 0;
    }
    if (d.rounds === undefined) {
      d.pause = null;
      d.rounds = 0;
      d.away = [];
      for (const p of d.players) p.points = p.hunts = 0;
    }
    d.settings = { ...DEFAULTS, ...d.settings };
    d.objectives ??= null;
    d.floor ??= { speakers: [], asking: [] };
    d.lines ??= [];
    d.lineId ??= 0;
    d.freed ??= [];
    for (const p of d.players) {
      p.mark ??= null;
      p.lead ??= null;
      p.took ??= p.wroteAt ??= p.askedAt ??= 0;
      p.wait ??= null;
      p.safeUntil ??= p.rescues ??= 0;
    }
  }

  static create(code: string, hostKey: string, practice: boolean, now: number): GameData {
    return {
      code,
      hostKey,
      practice,
      phase: 'lobby',
      settings: practice
        ? { ...DEFAULTS, duration: 5, pingEvery: 20, headStart: 15, shrinks: 3, hunters: 1, powerups: 2 }
        : { ...DEFAULTS },
      zone: null,
      plan: null,
      hostId: '',
      players: [],
      createdAt: now,
      touchedAt: now,
      startedAt: 0,
      hideUntil: 0,
      endsAt: 0,
      endedAt: 0,
      nextPing: 0,
      drop: null,
      nextDrop: 0,
      stageSeen: 0,
      closingSeen: 0,
      winner: null,
      tickedAt: now,
      pause: null,
      rounds: 0,
      away: [],
      objectives: null,
      floor: { speakers: [], asking: [] },
      lines: [],
      lineId: 0,
      freed: [],
    };
  }

  get running() {
    return this.d.phase === 'hiding' || this.d.phase === 'active';
  }

  player(id: string) {
    return this.d.players.find((p) => p.id === id);
  }

  private having(role: Role) {
    return this.d.players.filter((p) => p.role === role);
  }

  /** Who they play for. Someone waiting to be set free is still one of the runners. */
  side(p: Player): Role {
    return p.wait ? 'runner' : p.role;
  }

  private tell(event: GameEvent, who: (p: Player) => boolean = () => true) {
    for (const p of this.d.players) if (!p.bot && who(p)) this.outbox.push({ to: p.id, event });
  }

  // ---- joining and leaving -------------------------------------------------

  join(name: string, hostKey: string | undefined, now: number): Player {
    return this.enter(this.newPlayer(this.freeName(cleanName(name)), false), hostKey, now);
  }

  /** Lets someone back in who was asleep when the last round was cleared away. */
  comeBack(token: string, now: number): Player | null {
    const { d } = this;
    const was = d.away.find((a) => a.token === token);
    if (!was) return null;
    const p = this.enter({ ...this.newPlayer('', false), ...was, name: this.freeName(was.name) }, undefined, now);
    d.away = d.away.filter((a) => a !== was);
    return p;
  }

  private enter(p: Player, hostKey: string | undefined, now: number): Player {
    const { d } = this;
    if (d.players.length >= MAX_PLAYERS) throw new Refused('This game is full.');
    if (d.phase !== 'lobby') {
      // Late arrivals wait for the host to give them a side, or for the next game.
      p.role = p.startRole = 'out';
    }
    if (!this.player(d.hostId) || (hostKey && hostKey === d.hostKey)) this.setHost(p.id);
    d.players.push(p);
    if (d.practice && d.players.length === 1) this.setBots(4);
    this.tell({ kind: 'joined', id: p.id }, (q) => q.id !== p.id);
    if (this.running) this.tell({ kind: 'late', id: p.id }, (q) => q.id === d.hostId);
    this.changed(now);
    return p;
  }

  private newPlayer(name: string, bot: boolean): Player {
    return {
      id: randomId(6),
      token: randomId(24),
      name,
      pin: 'auto',
      role: 'runner',
      startRole: 'runner',
      online: true,
      offlineAt: 0,
      gps: bot ? 'ok' : 'none',
      bot,
      fix: null,
      anchor: null,
      trackedAt: 0,
      distance: 0,
      catches: 0,
      caughtAt: null,
      caughtBy: null,
      caughtHow: null,
      tag: '',
      powerups: { ghost: 0, decoy: 0, scan: 0 },
      armed: null,
      decoyAt: null,
      pings: [],
      outsideSince: null,
      exposed: false,
      misses: 0,
      lockedUntil: 0,
      saidAt: 0,
      mark: null,
      target: null,
      points: 0,
      hunts: 0,
      lead: null,
      took: 0,
      wroteAt: 0,
      askedAt: 0,
      wait: null,
      safeUntil: 0,
      rescues: 0,
    };
  }

  private freeName(name: string) {
    const taken = new Set(this.d.players.map((p) => p.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; ; i++) {
      const next = `${[...name].slice(0, NAME_LENGTH - 3).join('')} ${i}`;
      if (!taken.has(next.toLowerCase())) return next;
    }
  }

  setOnline(id: string, online: boolean, now: number) {
    const p = this.player(id);
    if (!p || p.online === online) return;
    p.online = online;
    if (online) p.left = false;
    p.offlineAt = online ? 0 : now;
    // The host left while everyone else's phone was asleep.
    const host = this.player(this.d.hostId);
    if (online && (!host || host.left)) this.passHost('');
    this.changed(now);
  }

  leave(id: string, now: number) {
    const { d } = this;
    const p = this.player(id);
    if (!p || p.left) return;
    this.tell({ kind: 'left', id }, (q) => q.id !== id);
    if (d.pause) d.pause.help = d.pause.help.filter((h) => h !== id);
    this.offFloor(id);
    if (d.phase === 'lobby') {
      d.players = d.players.filter((q) => q.id !== id);
    } else {
      p.online = false;
      p.offlineAt = now;
      p.left = true;
      // The old key would let someone who was removed watch the rest of the game.
      p.token = randomId(24);
      if (this.running) {
        if (p.role === 'runner') this.takeOut(p, null, 'left', now, 'out');
        else p.role = 'out';
        p.wait = null;
      }
    }
    this.checkWin(now);
    if (d.hostId === id) this.passHost(id);
    this.changed(now);
  }

  private passHost(from: string) {
    const here = this.d.players.filter((p) => p.id !== from && p.online && !p.bot);
    // Never a latecomer while the game is on: the host can give out sides, and so see people.
    const next = here.find((p) => this.tookPart(p)) ?? (this.running ? null : here[0]);
    if (!next) return;
    this.setHost(next.id);
    this.tell({ kind: 'host', id: next.id });
  }

  private setHost(id: string) {
    const { d } = this;
    d.hostId = id;
    // They no longer have to ask. Everyone else who did is now asking them.
    d.floor.asking = d.floor.asking.filter((a) => a !== id);
  }

  // ---- messages --------------------------------------------------------------

  handle(id: string, m: ClientMsg, now: number) {
    const p = this.player(id);
    if (!p) return;
    const { d } = this;
    d.touchedAt = now;
    const host = () => {
      if (d.hostId !== id) throw new Refused('Only the host can do that.');
    };
    const lobby = () => {
      if (d.phase !== 'lobby') throw new Refused('The game has already started.');
    };

    const playing = () => {
      if (d.pause) throw new Refused('The game is paused.');
    };

    switch (m.t) {
      case 'loc':
        return this.locate(p, m, now);
      case 'gps':
        if (m.gps !== 'ok' && m.gps !== 'denied' && m.gps !== 'none') return;
        if (p.gps === m.gps) return;
        p.gps = m.gps;
        break;
      case 'name': {
        lobby();
        const name = cleanName(m.name);
        if (name === p.name) return;
        p.name = '';
        p.name = this.freeName(name);
        break;
      }
      case 'leave':
        return this.leave(id, now);
      case 'settings':
        host();
        lobby();
        d.settings = mergeSettings(d.settings, m.patch);
        break;
      case 'zone': {
        host();
        lobby();
        const zone = checkZone(m.zone);
        if (typeof zone === 'string') throw new Refused(zone);
        d.zone = zone;
        break;
      }
      case 'pin': {
        host();
        lobby();
        const q = this.player(m.id);
        if (!q || !['auto', 'hunter', 'runner'].includes(m.pin)) return;
        q.pin = m.pin;
        break;
      }
      case 'bots':
        host();
        lobby();
        if (!d.practice) throw new Refused('Bots only play in practice games.');
        this.setBots(m.n);
        break;
      case 'kick':
        host();
        if (m.id === id) return;
        return this.leave(m.id, now);
      case 'role': {
        host();
        const q = this.player(m.id);
        if (!q || !this.running || !['hunter', 'runner', 'out'].includes(m.role)) return;
        if (q.left) throw new Refused('They have left the game.');
        this.assign(q, m.role, now);
        break;
      }
      case 'start':
        host();
        lobby();
        this.start(now);
        break;
      case 'end':
        host();
        if (!this.running) return;
        this.end(this.having('runner').length ? 'runners' : 'hunters', now);
        break;
      case 'again':
        host();
        if (d.phase !== 'ended') return;
        this.reset();
        break;
      case 'pause': {
        if (!this.running || !this.tookPart(p)) return;
        const help = m.help === true;
        if (!help) host();
        if (d.pause && (!help || d.pause.help.includes(id))) return;
        d.pause ??= { at: now, by: id, help: [] };
        if (help) d.pause.help.push(id);
        this.tell({ kind: 'paused', id, help });
        break;
      }
      case 'ok':
        if (!d.pause?.help.includes(id)) return;
        d.pause.help = d.pause.help.filter((h) => h !== id);
        this.tell({ kind: 'ok', id });
        break;
      case 'carryOn':
        host();
        if (!d.pause) return;
        this.unpause(now);
        this.tell({ kind: 'resumed' });
        break;
      case 'catch':
        playing();
        this.tryCatch(p, m.tag, now);
        break;
      case 'caught':
        playing();
        if (d.phase !== 'active' || p.role !== 'runner') return;
        if (now < p.safeUntil) throw new Refused(`You cannot be caught for another ${secondsTo(p.safeUntil, now)}.`);
        this.takeOut(p, this.nearestHunter(p, 150), 'tag', now);
        break;
      case 'ghost':
        playing();
        this.spend(p, 'ghost');
        p.armed = 'ghost';
        break;
      case 'decoy': {
        playing();
        const at = m.at;
        if (!at || !Number.isFinite(at.lat) || !Number.isFinite(at.lng) || !d.plan) return;
        if (!insideZone(zoneStateAt(d.plan, now), at, now)) {
          throw new Refused('Put the decoy inside the zone.');
        }
        this.spend(p, 'decoy');
        p.armed = 'decoy';
        p.decoyAt = { lat: at.lat, lng: at.lng };
        break;
      }
      case 'scan':
        playing();
        if (d.phase !== 'active' || p.role !== 'hunter') return;
        if (p.powerups.scan < 1) throw new Refused('No scans left.');
        p.powerups.scan--;
        this.tell({ kind: 'scan', id });
        this.ping(now);
        break;
      case 'say': {
        // Checked against the sender's own side, so a call can only be one of theirs.
        const side = this.side(p);
        if (!this.running || side === 'out' || typeof m.what !== 'string' || !Object.hasOwn(SAYINGS[side], m.what)) return;
        if (now - p.saidAt < SAY_EVERY) return;
        p.saidAt = now;
        const what: Saying = m.what;
        return this.tell({ kind: 'said', id, what }, (q) => this.side(q) === side && q.id !== id);
      }
      case 'mark': {
        playing();
        const side = this.side(p);
        if (!this.running || side === 'out') return;
        const { at } = m;
        if (at === null) {
          p.mark = null;
          break;
        }
        if (!at || !Number.isFinite(at.lat) || !Number.isFinite(at.lng) || Math.abs(at.lat) > 85 || Math.abs(at.lng) > 180) return;
        if (now - p.saidAt < SAY_EVERY) return;
        p.saidAt = now;
        p.mark = { lat: round(at.lat), lng: round(at.lng), at: now, until: now + MARK_LASTS };
        this.tell({ kind: 'marked', id }, (q) => this.side(q) === side && q.id !== id);
        break;
      }
      case 'text':
        return this.write(p, m.to, m.text, now);
      case 'ask': {
        const { asking, speakers } = d.floor;
        if (m.on !== true) {
          if (!asking.includes(id) && !speakers.includes(id)) return;
          this.offFloor(id);
          break;
        }
        if (d.hostId === id || asking.includes(id) || speakers.includes(id)) return;
        asking.push(id);
        if (now - p.askedAt >= ASK_EVERY) {
          p.askedAt = now;
          this.tell({ kind: 'asks', id }, (q) => q.id === d.hostId);
        }
        break;
      }
      case 'grant': {
        host();
        const q = this.player(m.id);
        if (!q || q.bot || q.left || q.id === id) return;
        const ok = m.ok === true;
        if (ok ? d.floor.speakers.includes(q.id) : !this.offFloor(q.id)) return;
        if (ok) {
          this.offFloor(q.id);
          d.floor.speakers.push(q.id);
        }
        this.tell({ kind: 'floor', ok }, (r) => r.id === q.id);
        break;
      }
      default:
        return;
    }
    this.changed(now);
  }

  // ---- talking -----------------------------------------------------------------

  /** Why this player may not talk or write there just now, if they may not. */
  barred(p: Player, to: Channel): string | null {
    const { hostId, floor } = this.d;
    if (to === 'team') return this.running ? null : 'Your team can talk once the game starts.';
    return hostId === p.id || floor.speakers.includes(p.id) ? null : 'Ask the host first if you want to talk to everyone.';
  }

  /** The one place that decides whose words reach whom. Asked again for every bit of sound. */
  reaches(from: Player, to: Channel, q: Player): boolean {
    if (from.id === q.id || q.bot) return false;
    // Somebody who only has the code is on nobody's side.
    return to === 'all' || (this.running && this.side(q) === this.side(from) && this.tookPart(q) === this.tookPart(from));
  }

  /** True if they were on it. */
  private offFloor(id: string): boolean {
    const { floor } = this.d;
    const was = floor.speakers.includes(id) || floor.asking.includes(id);
    floor.speakers = floor.speakers.filter((s) => s !== id);
    floor.asking = floor.asking.filter((s) => s !== id);
    return was;
  }

  private write(p: Player, to: Channel, said: unknown, now: number) {
    const { d } = this;
    if (to !== 'team' && to !== 'all') return;
    const text = cleanLine(said);
    if (!text) return;
    const barred = this.barred(p, to);
    if (barred) throw new Refused(barred);
    const wroteAt = Math.max(p.wroteAt, now - WRITE_BURST) + WRITE_EVERY;
    if (wroteAt > now) throw new Refused('Not so fast. Wait a moment, then send it again.');
    p.wroteAt = wroteAt;
    const line: Line = { id: ++d.lineId, from: p.id, name: p.name, to, text, at: now };
    const readers = d.players.filter((q) => q === p || this.reaches(p, to, q)).map((q) => q.id);
    d.lines = [...d.lines, { ...line, for: to === 'all' ? null : readers }].slice(-LINES_KEPT);
    for (const id of readers) this.post.push({ to: id, line });
  }

  /** Every line kept that was meant for this player when it was written, whatever side they are on now. */
  linesFor(p: Player): Line[] {
    return this.d.lines.filter((l) => !l.for || l.for.includes(p.id)).map(({ for: _, ...line }) => line);
  }

  private spend(p: Player, kind: 'ghost' | 'decoy') {
    if (!this.running || p.role !== 'runner') throw new Refused('Only runners can use that.');
    if (p.armed) throw new Refused('You already have one ready for the next ping.');
    if (p.powerups[kind] < 1) throw new Refused('None left.');
    p.powerups[kind]--;
  }

  private changed(now: number) {
    this.d.touchedAt = now;
    this.dirty = true;
  }

  // ---- match flow ------------------------------------------------------------

  start(now: number) {
    const { d } = this;
    if (!d.zone) throw new Refused('Set the zone first.');
    if (d.players.length < 2) throw new Refused('You need at least 2 players.');

    const hunters = new Set(d.players.filter((p) => p.pin === 'hunter').map((p) => p.id));
    const pool = d.players.filter((p) => p.pin === 'auto');
    const want = huntersFor(d.settings, d.players.length);
    while (hunters.size < want && pool.length) {
      // Nobody can play if the only hunter closed the page before the start.
      const here = pool.filter((p) => p.online);
      const from = here.length ? here : pool;
      // Whoever has hunted least goes first, so nobody hunts twice before everyone has had a turn.
      const least = Math.min(...from.map((p) => p.hunts));
      const next = from.filter((p) => p.hunts === least);
      const pick = next[Math.floor(this.random() * next.length)];
      pool.splice(pool.indexOf(pick), 1);
      hunters.add(pick.id);
    }
    if (!hunters.size) throw new Refused('Everyone is set as a runner. Pick a hunter.');
    if (hunters.size === d.players.length) throw new Refused('Everyone is set as a hunter. Pick a runner.');

    const s = d.settings;
    d.phase = 'hiding';
    d.startedAt = now;
    d.hideUntil = now + s.headStart * 1000;
    d.endsAt = d.hideUntil + s.duration * 60_000;
    d.nextPing = d.hideUntil + s.pingEvery * 1000;
    d.plan = planZone(
      d.zone,
      d.hideUntil,
      d.endsAt,
      { stages: s.shrinks, finalPct: s.finalPct, wander: s.wander },
      this.random,
    );
    d.drop = null;
    d.nextDrop = d.hideUntil + this.dropEvery;
    d.stageSeen = 0;
    d.closingSeen = 0;
    d.winner = null;
    d.tickedAt = now;
    const total = objectivesFor(s);
    d.objectives = total ? { total, taken: 0, made: 0, open: [] } : null;
    this.openObjectives(now);
    d.freed = [];
    this.clearTracks = true;
    this.tracks = [];
    for (const p of d.players) {
      p.role = p.startRole = hunters.has(p.id) ? 'hunter' : 'runner';
      p.powerups =
        p.role === 'hunter'
          ? { ghost: 0, decoy: 0, scan: s.powerups }
          : { ghost: s.powerups, decoy: s.powerups, scan: 0 };
      p.tag = p.role === 'runner' ? this.freeTag() : '';
      p.fix = p.bot ? { ...this.randomSpot(now), acc: 5, at: now } : null;
    }
    this.tell({ kind: 'started' });
    this.changed(now);
  }

  private freeTag() {
    for (;;) {
      const tag = String(Math.floor(this.random() * 10_000)).padStart(4, '0');
      if (!this.d.players.some((p) => p.tag === tag)) return tag;
    }
  }

  private reset() {
    const { d } = this;
    for (const p of d.players) if (p.startRole === 'hunter') p.hunts++;
    d.away = [...d.players.filter((p) => !p.online && !p.bot && !p.left), ...d.away]
      .slice(0, MAX_PLAYERS)
      .map(({ id, token, name, points, hunts }) => ({ id, token, name, points, hunts }));
    d.phase = 'lobby';
    d.plan = null;
    d.drop = null;
    d.objectives = null;
    // Sides are drawn again, so what was said to a side goes.
    d.lines = d.lines.filter((l) => !l.for);
    d.winner = null;
    d.startedAt = d.hideUntil = d.endsAt = d.endedAt = d.nextPing = 0;
    d.players = d.players
      .filter((p) => p.online || p.bot)
      .map((p) => ({
        ...this.newPlayer(p.name, p.bot),
        id: p.id,
        token: p.token,
        pin: p.pin,
        gps: p.gps,
        points: p.points,
        hunts: p.hunts,
        wroteAt: p.wroteAt,
        askedAt: p.askedAt,
      }));
    this.clearTracks = true;
    this.tracks = [];
  }

  /** Moves the clock on. Safe to call late, early or twice. */
  advance(now: number) {
    const { d } = this;
    const host = this.player(d.hostId);
    if (host && !host.online && now - host.offlineAt >= HOST_GRACE) {
      const before = d.hostId;
      this.passHost(before);
      if (d.hostId !== before) this.dirty = true;
    }
    if (!this.running) return;
    if (d.pause) {
      d.tickedAt = now;
      if (now - d.pause.at >= PAUSE_LIMIT) this.end('runners', now);
      return;
    }

    const dt = Math.min(5, Math.max(0, (now - d.tickedAt) / 1000));
    d.tickedAt = now;
    if (d.practice && dt > 0) this.moveBots(dt, now);

    for (const p of d.players) {
      if (!p.mark || now < p.mark.until) continue;
      p.mark = null;
      this.dirty = true;
    }

    if (d.phase === 'hiding' && now >= d.hideUntil) {
      d.phase = 'active';
      this.tell({ kind: 'released' });
      this.dirty = true;
    }
    if (d.phase !== 'active') return;

    // Runners who had a job to do have not done it.
    if (now >= d.endsAt) return this.end(d.objectives ? 'hunters' : 'runners', now);

    for (const p of d.players) {
      const lost = p.role !== 'out' && (!p.fix || now - p.fix.at > LOST_AFTER);
      if (lost === !!p.lost) continue;
      p.lost = lost;
      this.dirty = true;
    }

    if (now >= d.nextPing) {
      this.ping(now);
      const every = d.settings.pingEvery * 1000;
      while (d.nextPing <= now) d.nextPing += every;
    }
    this.announceZone(now);
    this.moveDrops(now);
    this.moveObjectives(dt * 1000, now);
    if (!this.running) return;
    this.moveRescues(dt * 1000, now);
    this.checkEdges(now);
    this.checkWin(now);
  }

  /**
   * Starts the clock again by moving the whole game so far forward by however long
   * it stood still. Every time stays right relative to every other, replay included.
   */
  private unpause(now: number) {
    const { d } = this;
    if (!d.pause) return;
    const by = now - d.pause.at;
    d.pause = null;
    d.startedAt += by;
    d.hideUntil += by;
    d.endsAt += by;
    d.nextPing += by;
    d.nextDrop += by;
    if (d.drop) {
      d.drop.at += by;
      d.drop.until += by;
    }
    for (const o of d.objectives?.open ?? []) o.until += by;
    for (const w of d.plan!.windows) {
      w.reveal += by;
      w.start += by;
      w.end += by;
    }
    for (const p of d.players) {
      if (p.caughtAt !== null) p.caughtAt += by;
      if (p.outsideSince !== null) p.outsideSince += by;
      p.trackedAt += by;
      p.lockedUntil += by;
      p.safeUntil += by;
      if (p.wait) p.wait.toldAt += by;
      if (p.mark) p.mark = { ...p.mark, at: p.mark.at + by, until: p.mark.until + by };
      if (p.lead) p.lead = { ...p.lead, at: p.lead.at + by };
      p.pings = p.pings.map((g) => ({ ...g, at: g.at + by }));
    }
  }

  /** About five a game, whatever its length. */
  private get dropEvery() {
    return Math.min(600, Math.max(45, this.d.settings.duration * 10)) * 1000;
  }

  private moveDrops(now: number) {
    const { d } = this;
    if (!d.settings.drops) return;
    if (d.drop && now >= d.drop.until) {
      d.drop = null;
      this.dirty = true;
    }
    if (now < d.nextDrop) return;
    while (d.nextDrop <= now) d.nextDrop += this.dropEvery;
    // Nothing worth racing for lands in the last moments.
    if (d.endsAt - now < 30_000) return;
    d.drop = { ...this.randomSpot(now), at: now, until: Math.min(d.nextDrop, d.endsAt) };
    this.tell({ kind: 'dropped' });
    this.dirty = true;
  }

  private tryLoot(p: Player) {
    const { d } = this;
    if (!d.drop || !p.fix || p.role === 'out' || d.phase !== 'active') return;
    // Allow for poor GPS, but only a little: this is a race.
    if (distance(p.fix, d.drop) > DROP_RANGE + Math.min(15, p.fix.acc / 2)) return;
    const what = p.role === 'hunter' ? 'scan' : this.random() < 0.5 ? 'ghost' : 'decoy';
    const side = p.role === 'hunter' ? 'hunters' : 'runners';
    d.drop = null;
    p.powerups[what]++;
    this.tell({ kind: 'looted', side, id: p.id, what }, (q) => q.role === p.role);
    this.tell({ kind: 'looted', side, id: null, what: null }, (q) => q.role !== p.role);
    this.dirty = true;
  }

  // ---- objectives --------------------------------------------------------------

  /** Keeps a few on the map, far from each other and from `last`. */
  private openObjectives(now: number, last: LatLng[] = []) {
    const o = this.d.objectives;
    if (!o) return;
    const lasts = Math.max(120_000, this.d.settings.duration * 15_000);
    while (o.open.length < Math.min(OBJECTIVES_OPEN, o.total - o.taken)) {
      const others = [...o.open, ...last];
      const room = (at: LatLng) => Math.min(Infinity, ...others.map((q) => distance(at, q)));
      const spots = Array.from({ length: others.length ? 12 : 1 }, () => this.randomSpot(now));
      const at = spots.reduce((best, spot) => (room(spot) > room(best) ? spot : best));
      const until = Math.max(now, this.d.hideUntil) + lasts;
      o.open.push({ id: ++o.made, lat: round(at.lat), lng: round(at.lng), until, held: 0 });
      this.dirty = true;
    }
  }

  /** Free runners standing at a spot, as far as their phones can tell. */
  private runnersAt(spot: LatLng, range: number, now: number): Player[] {
    return this.having('runner').filter(
      ({ fix }) => fix && now - fix.at <= HOLD_FRESH && distance(fix, spot) <= range + Math.min(15, fix.acc / 2),
    );
  }

  /** Fills while anyone is there, and slowly empties while nobody is. True at each quarter, which is often enough to say. */
  private hold(it: { held: number }, there: boolean, full: number, ms: number): boolean {
    const quarter = Math.ceil((it.held / full) * 4);
    it.held = there ? it.held + ms : Math.max(0, it.held - ms / 3);
    return Math.ceil((it.held / full) * 4) !== quarter;
  }

  private moveObjectives(ms: number, now: number) {
    const o = this.d.objectives;
    if (!o) return;
    const { to, base } = zoneStateAt(this.d.plan!, now);
    for (const spot of [...o.open]) {
      const there = this.runnersAt(spot, OBJECTIVE_RANGE, now);
      const news = this.hold(spot, !!there.length, OBJECTIVE_HOLD, ms);
      if (spot.held >= OBJECTIVE_HOLD) {
        this.take(spot, there, now);
        if (!this.running) return;
      } else if (!there.length && (now >= spot.until || distance(spot, to.c) > to.r || !insideBase(base, spot))) {
        // Never from under somebody's feet: they will have it in a moment.
        o.open = o.open.filter((q) => q !== spot);
        this.openObjectives(now, [spot]);
      } else if (news) {
        // Only runners know how it is going.
        for (const p of this.having('runner')) this.fresh.add(p.id);
      }
    }
  }

  private take(spot: Spot, there: Player[], now: number) {
    const o = this.d.objectives!;
    o.taken++;
    o.open = o.open.filter((q) => q !== spot);
    for (const p of there) p.took++;
    const left = o.total - o.taken;
    this.tell({ kind: 'taken', id: there[0].id, left }, (q) => q.role === 'runner');
    this.tell({ kind: 'taken', id: null, left }, (q) => q.role !== 'runner');
    this.changed(now);
    if (left) this.openObjectives(now, [spot]);
    else this.end('runners', now);
  }

  // ---- setting people free ------------------------------------------------------

  private moveRescues(ms: number, now: number) {
    for (const p of this.d.players) {
      const { wait } = p;
      if (!wait?.spot) continue;
      // Not while nobody can catch them, or two friends could set each other free for ever.
      const there = this.runnersAt(wait.spot, RESCUE_RANGE, now).filter((q) => now >= q.safeUntil);
      const begun = !wait.held && there.length;
      const news = this.hold(wait, !!there.length, RESCUE_HOLD, ms);
      if (wait.held >= RESCUE_HOLD) {
        this.setFree(p, there, now);
        continue;
      }
      // Hunters must not learn that anything is happening here, so not even an empty update goes to them.
      if (news) for (const q of [p, ...this.having('runner')]) this.fresh.add(q.id);
      if (!begun || now - wait.toldAt < FREEING_EVERY) continue;
      wait.toldAt = now;
      this.tell({ kind: 'freeing', id: p.id, by: there[0].id }, (q) => q.role === 'runner');
      // A hunter may be looking over their shoulder.
      this.tell({ kind: 'freeing', id: p.id, by: null }, (q) => q === p);
    }
  }

  private setFree(p: Player, there: Player[], now: number) {
    const { d } = this;
    const by = there[0].id;
    for (const q of there) q.rescues++;
    d.freed = [...d.freed, { id: p.id, by: p.caughtBy, at: p.caughtAt! - d.startedAt, until: now - d.startedAt }].slice(-FREED_KEPT);
    p.role = 'runner';
    p.wait = p.caughtAt = p.caughtBy = p.caughtHow = null;
    p.tag = this.freeTag();
    p.safeUntil = now + RESCUE_SAFE;
    this.tell({ kind: 'freed', id: p.id, by }, (q) => q.role === 'runner');
    this.tell({ kind: 'freed', id: p.id, by: null }, (q) => q.role !== 'runner');
    this.changed(now);
  }

  /** Where they were caught. The hunter was right there, so their phone will do if the runner's has gone quiet. */
  private whereCaught({ fix }: Player, by: Player | null, now: number): LatLng | null {
    const quiet = !fix || now - fix.at > HOLD_FRESH;
    const at = quiet && by?.fix && by.fix.at > (fix?.at ?? 0) ? by.fix : fix;
    return at && { lat: round(at.lat), lng: round(at.lng) };
  }

  /** Catches that were undone, for the replay. */
  freed(): Freed[] {
    const { startedAt, freed } = this.d;
    return freed.map((f) => ({ ...f, at: f.at + startedAt, until: f.until + startedAt }));
  }

  private announceZone(now: number) {
    const { d } = this;
    const z = zoneStateAt(d.plan!, now);
    if (!z.stages) return;
    if (z.stage !== d.stageSeen) {
      d.stageSeen = z.stage;
      this.tell({ kind: 'zone', stage: z.stage });
      this.dirty = true;
    }
    if (now >= z.start && d.closingSeen !== z.stage) {
      d.closingSeen = z.stage;
      this.tell({ kind: 'closing' });
    }
  }

  private checkEdges(now: number) {
    const { d } = this;
    const z = zoneStateAt(d.plan!, now);
    for (const p of this.having('runner')) {
      if (!p.fix) continue;
      // Give imprecise GPS the benefit of the doubt.
      const outside = edgeDistance(z, p.fix, now) < -Math.min(20, p.fix.acc / 2);
      if (!outside) {
        if (p.outsideSince === null) continue;
        p.outsideSince = null;
        p.exposed = false;
        this.tell({ kind: 'back' }, (q) => q.id === p.id);
        this.dirty = true;
      } else if (p.outsideSince === null) {
        p.outsideSince = now;
        this.tell({ kind: 'outside' }, (q) => q.id === p.id);
        this.dirty = true;
      } else if (!p.exposed && now - p.outsideSince >= d.settings.grace * 1000) {
        if (d.settings.penalty === 'out') {
          this.takeOut(p, null, 'zone', now);
        } else {
          p.exposed = true;
          this.tell({ kind: 'exposed', id: p.id }, (q) => q.id === p.id || q.role !== 'runner');
        }
        this.dirty = true;
      }
    }
  }

  private ping(now: number) {
    const { d } = this;
    const slipped = new Set<string>();
    for (const p of d.players) {
      if (p.role === 'out') continue;
      const armed = p.role === 'runner' ? p.armed : null;
      p.armed = null;
      if (armed === 'ghost') {
        slipped.add(p.id);
        this.tell({ kind: 'ghosted', id: p.id }, (q) => q.role !== 'runner' || q.id === p.id);
        continue;
      }
      const at = armed === 'decoy' ? p.decoyAt : p.fix;
      if (!at) continue;
      // A decoy is rounded and aged like the real thing, or it would give itself away.
      const age = p.fix ? Math.round((now - p.fix.at) / 1000) : 0;
      p.pings = [{ lat: round(at.lat), lng: round(at.lng), at: now, age }, ...p.pings].slice(0, PING_HISTORY);
      if (armed === 'decoy') p.decoyAt = null;
    }
    if (d.settings.compassOnly) for (const p of this.having('hunter')) p.lead = this.leadFor(p, now);
    this.tell({ kind: 'pinged' }, (q) => !slipped.has(q.id));
    this.dirty = true;
  }

  /** The way to whichever runner has just been pinged nearest. Rough on purpose. */
  private leadFor(p: Player, now: number): Lead | null {
    const { fix } = p;
    if (!fix || now - fix.at > LOST_AFTER) return null;
    const pings = this.having('runner').flatMap((r) => r.pings.slice(0, 1).filter((g) => g.at === now));
    if (!pings.length) return null;
    const near = pings.reduce((best, g) => (distance(fix, g) < distance(fix, best) ? g : best));
    const m = distance(fix, near);
    const step = m < 300 ? 25 : m < 1000 ? 50 : 100;
    return {
      bearing: (Math.round(bearing(fix, near) / 5) * 5) % 360,
      metres: Math.max(step, Math.round(m / step) * step),
      at: now,
    };
  }

  // ---- catching --------------------------------------------------------------

  private tryCatch(p: Player, tag: string | undefined, now: number) {
    const { d } = this;
    if (d.phase !== 'active' || p.role !== 'hunter') return;
    if (tag === undefined) {
      const near = this.having('runner').filter(
        (q) => q.bot && q.fix && p.fix && distance(q.fix, p.fix) <= BOT_TAG_RANGE,
      );
      const bot = near.find((q) => now >= q.safeUntil) ?? near[0];
      if (!d.practice || !bot) throw new Refused('Nobody close enough. Keep moving.');
      return this.tagged(bot, p, now);
    }
    if (now < p.lockedUntil) {
      throw new Refused(`Too many tries. Wait ${secondsTo(p.lockedUntil, now)}.`);
    }
    const q = this.having('runner').find((r) => r.tag === tag);
    if (!q) {
      // Twice as long each time, or a hunter could sit and work through every number.
      if (++p.misses % TAG_TRIES === 0) p.lockedUntil = now + TAG_LOCK * 2 ** (p.misses / TAG_TRIES - 1);
      throw new Refused('No runner has that tag code.');
    }
    p.misses = 0;
    this.tagged(q, p, now);
  }

  private tagged(q: Player, by: Player, now: number) {
    if (now < q.safeUntil) throw new Refused(`${q.name} was only just set free. Wait ${secondsTo(q.safeUntil, now)}.`);
    this.takeOut(q, by, 'tag', now);
  }

  private nearestHunter(p: Player, within: number): Player | null {
    let best: Player | null = null;
    let bestD = within;
    for (const h of this.having('hunter')) {
      if (!h.fix || !p.fix) continue;
      const m = distance(h.fix, p.fix);
      if (m <= bestD) {
        best = h;
        bestD = m;
      }
    }
    return best;
  }

  private takeOut(p: Player, by: Player | null, how: CatchHow, now: number, to: Role = this.d.settings.infection ? 'hunter' : 'out') {
    // A pause is no time at all, so leaving during one counts from when it began.
    p.caughtAt = this.d.pause?.at ?? now;
    p.caughtBy = by?.id ?? null;
    p.caughtHow = how;
    if (by) by.catches++;
    const { powerups } = p;
    this.toSidelines(p, to);
    // Only a catch can be undone. Leaving, the zone and the host are for good.
    if (how === 'tag' && rescueOn(this.d.settings)) {
      p.wait = { spot: this.whereCaught(p, by, now), held: 0, toldAt: 0 };
      p.powerups = powerups;
    }
    this.tell({ kind: 'caught', id: p.id, by: p.caughtBy, how, waiting: !!p.wait });
    this.checkWin(now);
    this.changed(now);
  }

  private toSidelines(p: Player, role: Role) {
    p.role = role;
    p.tag = '';
    p.mark = null;
    p.armed = null;
    p.decoyAt = null;
    p.pings = [];
    p.outsideSince = null;
    p.exposed = false;
    p.powerups = { ghost: 0, decoy: 0, scan: 0 };
    p.lead = null;
    p.target = null;
    p.wait = null;
    p.safeUntil = 0;
  }

  /** Host override: fixes mistakes and places late arrivals. */
  private assign(p: Player, role: Role, now: number) {
    const forGood = p.wait && role === 'out';
    if (p.role === role && !forGood) return;
    if (p.role === 'runner' || forGood) return this.takeOut(p, null, 'host', now, role);
    const neverPlayed = p.startRole === 'out';
    this.toSidelines(p, role);
    if (neverPlayed) p.startRole = role;
    if (role === 'runner') {
      const by = p.caughtBy && this.player(p.caughtBy);
      if (by) by.catches = Math.max(0, by.catches - 1);
      p.caughtAt = p.caughtBy = p.caughtHow = null;
      p.tag = this.freeTag();
      if (p.startRole === 'hunter') p.startRole = 'runner';
    }
    this.checkWin(now);
  }

  private checkWin(now: number) {
    if (!this.running) return;
    if (!this.having('runner').length) this.end('hunters', now);
    else if (!this.having('hunter').length) this.end('runners', now);
  }

  private end(winner: Side, now: number) {
    const { d } = this;
    if (d.phase === 'ended') return;
    this.unpause(now);
    d.phase = 'ended';
    d.rounds++;
    d.winner = winner;
    d.endedAt = now;
    for (const p of d.players) {
      p.exposed = false;
      p.outsideSince = null;
      p.wait = null;
      p.safeUntil = 0;
      p.points += p.catches * POINTS.catch + p.took * POINTS.objective + p.rescues * POINTS.rescue;
      // Hiding until the end is not getting away if they left the objectives.
      if (winner === 'runners' && p.startRole === 'runner' && p.caughtAt === null) p.points += POINTS.away;
    }
    this.tell({ kind: 'ended', winner });
    this.changed(now);
  }

  // ---- movement --------------------------------------------------------------

  private locate(p: Player, m: { lat: number; lng: number; acc: number }, now: number) {
    if (!this.running || (p.role === 'out' && !p.wait && !this.needsHelp(p))) return;
    if (!Number.isFinite(m.lat) || !Number.isFinite(m.lng)) return;
    if (Math.abs(m.lat) > 85 || Math.abs(m.lng) > 180) return;
    const acc = Number.isFinite(m.acc) ? Math.max(1, Math.min(5000, m.acc)) : 50;
    if (p.fix) {
      const age = now - p.fix.at;
      if (age < 400) return;
      // A wildly vague fix is only worth having once the good one has gone stale.
      if (acc > 100 && acc > p.fix.acc * 2 && age < 20_000) return;
    }
    p.fix = { lat: m.lat, lng: m.lng, acc, at: now };
    this.moved = true;
    if (p.gps !== 'ok') {
      p.gps = 'ok';
      this.dirty = true;
    }
    if (p.wait) {
      // They stay where they were caught, whatever they do next. This only matters if nobody knew where that was.
      if (p.wait.spot) return;
      p.wait.spot = { lat: round(m.lat), lng: round(m.lng) };
      this.dirty = true;
      return;
    }
    if (!this.d.pause) this.record(p, now);
  }

  private record(p: Player, now: number) {
    const fix = p.fix!;
    this.tryLoot(p);
    if (!p.anchor) p.anchor = { lat: fix.lat, lng: fix.lng };
    const moved = distance(p.anchor, fix);
    if (moved > Math.max(8, Math.min(40, fix.acc))) {
      p.distance += moved;
      p.anchor = { lat: fix.lat, lng: fix.lng };
    }
    if (now - p.trackedAt >= 5000) {
      p.trackedAt = now;
      this.tracks.push([p.id, now - this.d.startedAt, round(fix.lat), round(fix.lng)]);
    }
  }

  // ---- bots ------------------------------------------------------------------

  setBots(n: number) {
    const { d } = this;
    const want = Number.isFinite(n) ? Math.max(0, Math.min(BOT_NAMES.length, Math.round(n))) : 0;
    const bots = d.players.filter((p) => p.bot);
    const keep = bots.slice(0, want);
    d.players = d.players.filter((p) => !p.bot || keep.includes(p));
    for (const name of BOT_NAMES) {
      if (d.players.filter((p) => p.bot).length >= want) break;
      if (!d.players.some((p) => p.name === name)) d.players.push(this.newPlayer(name, true));
    }
  }

  private randomSpot(now: number): LatLng {
    const z = zoneStateAt(this.d.plan!, now);
    // Aim for ground that will survive the next shrink.
    const k = z.to;
    for (let i = 0; i < 30; i++) {
      const at = offset(k.c, Math.sqrt(this.random()) * k.r * 0.9, this.random() * 360);
      if (insideBase(z.base, at)) return at;
    }
    return k.c;
  }

  private moveBots(dt: number, now: number) {
    const hunters = this.having('hunter').filter((p) => p.fix);
    const wanted = [...(this.d.objectives?.open ?? []), ...this.waitingSpots()];
    for (const b of this.d.players) {
      if (!b.bot || b.role === 'out' || !b.fix) continue;
      if (b.role === 'hunter' && this.d.phase === 'hiding') continue;
      let speed = b.role === 'hunter' ? 2.7 : 1.7;

      if (b.role === 'runner') {
        const threat = hunters.find((h) => distance(h.fix!, b.fix!) < 45);
        if (threat) {
          speed = 2.9;
          const away = offset(b.fix, 40, bearing(threat.fix!, b.fix) + (this.random() - 0.5) * 60);
          b.target = insideZone(zoneStateAt(this.d.plan!, now), away, now) ? away : this.randomSpot(now);
        } else if (wanted.some((spot) => distance(spot, b.fix!) < 10)) {
          // Stay put until it is theirs, or their friend is free.
          b.fix.at = now;
          b.target = null;
          this.record(b, now);
          continue;
        }
        if (this.random() < 0.002 * dt && b.powerups.ghost && !b.armed) {
          b.powerups.ghost--;
          b.armed = 'ghost';
        }
      } else {
        // Bot hunters play fair: they chase pings and exposed runners, or what they could plainly see.
        const seen = this.having('runner').filter((r) => r.fix && now >= r.safeUntil && distance(r.fix, b.fix!) < 30);
        const near = (a: LatLng) => distance(a, b.fix!);
        if (seen.length) {
          const prey = seen.sort((x, y) => near(x.fix!) - near(y.fix!))[0];
          b.target = prey.fix;
          if (near(prey.fix!) < 7) {
            this.takeOut(prey, b, 'tag', now);
            if (!this.running) return;
            b.target = null;
            continue;
          }
        } else if (!b.target || b.lead) {
          const fresh = this.having('runner')
            .map((r) => r.pings[0])
            .filter((g) => g && now - g.at < this.d.settings.pingEvery * 1000)
            .sort((x, y) => near(x) - near(y));
          const heard = this.d.settings.compassOnly ? b.lead && offset(b.fix, b.lead.metres, b.lead.bearing) : fresh[0];
          b.target = heard && near(heard) > 15 ? heard : this.randomSpot(now);
          // A direction is only good from where it was given.
          b.lead = null;
        }
      }

      if (!b.target || distance(b.fix, b.target) < 4) b.target = null;
      const target = b.target ?? (b.target = this.lure(b) ?? this.randomSpot(now));
      const step = Math.min(speed * dt, distance(b.fix, target));
      b.fix = { ...offset(b.fix, step, bearing(b.fix, target)), acc: 5, at: now };
      this.moved = true;
      this.record(b, now);
    }
  }

  /** Something on the map worth a bot's while, now and then. */
  private lure(b: Player): LatLng | null {
    const { drop, objectives } = this.d;
    if (drop && this.random() < 0.3) return { lat: drop.lat, lng: drop.lng };
    // Hunters keep an eye on the people they caught, unless they only have a compass.
    const waiting = b.role === 'runner' || !this.d.settings.compassOnly ? this.waitingSpots() : [];
    if (waiting.length && this.random() < (b.role === 'runner' ? 0.6 : 0.2)) return waiting[Math.floor(this.random() * waiting.length)];
    if (!objectives?.open.length || this.random() < (b.role === 'runner' ? 0.3 : 0.7)) return null;
    const { lat, lng } = objectives.open[Math.floor(this.random() * objectives.open.length)];
    return { lat, lng };
  }

  private waitingSpots(): LatLng[] {
    return this.d.players.flatMap((p) => p.wait?.spot ?? []);
  }

  // ---- what each player may see ------------------------------------------------

  private needsHelp(p: Player): boolean {
    return !!this.d.pause?.help.includes(p.id);
  }

  /** Someone who only has the code learns nothing about where people are, or were. */
  tookPart(p: Player): boolean {
    return p.startRole !== 'out';
  }

  /**
   * The one place that decides who sees whom live. Hunters never get a runner here
   * unless that runner stayed outside the zone past the grace period, or asked for help.
   * Nor does a caught one, even while waiting to be set free: a hunter may be looking at their phone.
   */
  private canSeeLive(viewer: Player, target: Player): boolean {
    if (!this.running || !this.tookPart(viewer) || viewer.id === target.id) return false;
    if (this.needsHelp(target)) return true;
    if (target.role === 'out') return false;
    if (target.role === 'hunter') return this.side(viewer) !== 'runner' || this.d.settings.huntersLive;
    if (viewer.role === 'runner') return this.d.settings.runnersTogether;
    return target.exposed && !viewer.wait;
  }

  private canSeePings(viewer: Player, target: Player): boolean {
    if (!this.running || !this.tookPart(viewer) || viewer.id === target.id || !target.pings.length) return false;
    if (target.role === 'runner') return this.side(viewer) !== 'runner' && !this.d.settings.compassOnly;
    return target.role === 'hunter' && this.side(viewer) === 'runner' && !this.d.settings.huntersLive;
  }

  liveFor(viewer: Player): LivePositions {
    const live: LivePositions = {};
    for (const p of this.d.players) {
      if (p.fix && this.canSeeLive(viewer, p)) {
        live[p.id] = [round(p.fix.lat), round(p.fix.lng), Math.round(p.fix.acc)];
      }
    }
    return live;
  }

  private objectivesFor(viewer: Player): Objectives | null {
    const o = this.d.objectives;
    const runner = viewer.role === 'runner';
    if (!o || (this.d.phase === 'hiding' && !runner)) return null;
    const open = o.open.map(({ held, ...spot }) => ({ ...spot, held: runner ? share(held, OBJECTIVE_HOLD) : 0 }));
    return { total: o.total, taken: o.taken, open };
  }

  /** Hunters caught them there, so they know the spots, but never that anyone has come to help. */
  private waitingFor(viewer: Player): Waiting[] {
    if (!this.tookPart(viewer) || (this.side(viewer) !== 'runner' && this.d.settings.compassOnly)) return [];
    return this.d.players.flatMap((p) => {
      if (!p.wait?.spot) return [];
      const told = viewer.role === 'runner' || viewer === p;
      return [{ id: p.id, ...p.wait.spot, held: told ? share(p.wait.held, RESCUE_HOLD) : 0 }];
    });
  }

  private floorFor(viewer: Player): Floor {
    const { speakers, asking } = this.d.floor;
    const here = (id: string) => !!this.player(id);
    return {
      speakers: speakers.filter(here),
      asking: asking.filter((id) => here(id) && (viewer.id === this.d.hostId || viewer.id === id)),
    };
  }

  viewFor(viewer: Player, now: number): StateMsg {
    const { d } = this;
    const pings: StateMsg['pings'] = {};
    const marks: StateMsg['marks'] = {};
    for (const p of d.players) if (this.canSeePings(viewer, p)) pings[p.id] = p.pings;
    const side = this.side(viewer);
    if (this.running && side !== 'out') {
      for (const p of d.players) if (p.mark && this.side(p) === side) marks[p.id] = p.mark;
    }
    return {
      t: 'state',
      now,
      game: {
        code: d.code,
        phase: d.phase,
        practice: d.practice,
        settings: d.settings,
        zone: d.zone,
        live: d.plan && zoneStateAt(d.plan, d.phase === 'ended' ? d.endedAt : (d.pause?.at ?? now)),
        hostId: d.hostId,
        startedAt: d.startedAt,
        hideUntil: d.hideUntil,
        endsAt: d.endsAt,
        endedAt: d.endedAt,
        nextPing: d.nextPing,
        drop: d.drop,
        objectives: this.objectivesFor(viewer),
        waiting: this.waitingFor(viewer),
        floor: this.floorFor(viewer),
        winner: d.winner,
        pause: d.pause,
        rounds: d.rounds,
      },
      you: {
        id: viewer.id,
        role: viewer.role,
        host: d.hostId === viewer.id,
        tag: viewer.tag,
        powerups: viewer.powerups,
        armed: viewer.armed,
        lastPing: viewer.role === 'runner' ? (viewer.pings[0] ?? null) : null,
        outsideSince: viewer.outsideSince,
        lead: viewer.role === 'hunter' && d.settings.compassOnly ? viewer.lead : null,
        safeUntil: viewer.safeUntil > (d.pause?.at ?? now) ? viewer.safeUntil : null,
      },
      players: d.players.map((p): PublicPlayer => ({
        id: p.id,
        name: p.name,
        role: p.role,
        startRole: p.startRole,
        pin: p.pin,
        online: p.online,
        gps: p.gps,
        bot: p.bot,
        lost: d.phase === 'active' && p.role !== 'out' && !!p.lost,
        exposed: p.exposed,
        catches: p.catches,
        distance: d.phase === 'ended' ? Math.round(p.distance) : 0,
        waiting: !!p.wait,
        caughtAt: p.caughtAt,
        caughtBy: p.caughtBy,
        caughtHow: p.caughtHow,
        points: p.points,
      })),
      pings,
      marks,
      live: this.liveFor(viewer),
    };
  }

  /** When everything about this game should be erased. */
  expiresAt(): number {
    const { d } = this;
    return d.phase === 'ended' ? d.endedAt + KEEP_RESULTS : d.touchedAt + KEEP_IDLE;
  }

  /** The next time `advance` must run even if nobody sends anything. An empty game has only its end to wait for. */
  nextWake(now: number, empty: boolean): number {
    const { pause, endsAt } = this.d;
    if (this.running) return empty ? Math.max(now + 1000, pause ? pause.at + PAUSE_LIMIT : endsAt) : now + 30_000;
    const host = this.player(this.d.hostId);
    const waiting = host && !host.online && this.d.players.some((p) => p.online && !p.bot);
    const at = waiting ? Math.min(this.expiresAt(), host.offlineAt + HOST_GRACE) : this.expiresAt();
    return Math.max(now + 1000, at);
  }
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
const share = (held: number, full: number) => Math.round((held / full) * 100) / 100;
const secondsTo = (at: number, now: number) => {
  const s = Math.ceil((at - now) / 1000);
  return s === 1 ? '1 second' : `${s} seconds`;
};

export function cleanName(name: unknown): string {
  const s = typeof name === 'string' ? name : '';
  // The odd ones out are letters that draw nothing, so they make names nobody can see.
  const clean = s.replace(/[\p{C}\s\u115F\u1160\u2800\u3164\uFFA0]+/gu, ' ').trim();
  return [...clean].slice(0, NAME_LENGTH).join('').trim() || 'Player';
}

export function randomId(n: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(bytes, (b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
}

/** Joiners stay, as emoji and some languages are built with them. */
function cleanLine(text: unknown): string {
  const s = typeof text === 'string' ? text : '';
  const clean = s.replace(/(?:(?![\u200C\u200D])[\p{C}\s])+/gu, ' ').trim();
  return /[^\p{C}\s]/u.test(clean) ? [...clean].slice(0, LINE_LENGTH).join('').trim() : '';
}
