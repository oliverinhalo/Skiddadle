import { type LatLng, bearing, distance, offset } from '../shared/geo';
import {
  BOT_TAG_RANGE,
  CLAIM_RANGE,
  CLAIM_WAIT,
  type CatchHow,
  type Channel,
  type Claim,
  type ClientMsg,
  DROP_RANGE,
  type Drop,
  type Floor,
  type Freed,
  GRAB_FREE,
  GRAB_HOLD,
  GRAB_RANGE,
  type GameEvent,
  type GameView,
  type Gps,
  type Happening,
  LAST_TEAM,
  HOUSE_RULES_LENGTH,
  LINE_LENGTH,
  LONGEST_WAIT,
  type Lead,
  type Line,
  type LivePositions,
  type LogEntry,
  MAX_PLAYERS,
  PLAN_AHEAD,
  type PushTo,
  SOON,
  type Mark,
  NAME_LENGTH,
  NEAR_DBM,
  NOISES,
  type Noise,
  TRY_EVERY,
  LOW_BATTERY,
  LINGER_RANGE,
  LINGER_WARNING,
  OBJECTIVES_OPEN,
  OBJECTIVE_HOLD,
  OBJECTIVE_RANGE,
  type Objectives,
  POINTS,
  type Pause,
  type Phase,
  type Pin,
  type Ping,
  type Proof,
  type PublicPlayer,
  RESCUE_HOLD,
  RESCUE_RANGE,
  RESCUE_SAFE,
  type Role,
  SAID_LENGTH,
  SAYINGS,
  SURPRISE_LASTS,
  SWAP_SAFE,
  type Saying,
  type Sent,
  type Side,
  type StateMsg,
  type Surprise,
  TAG_SAFE,
  TOUCH_DBM,
  TRAIL_PART,
  type Track,
  type Turn,
  WARM_DBM,
  type Waiting,
  type Warmth,
  askTime,
  isReferee,
  judgeTime,
  newest,
} from '../shared/protocol';
import { type Notice, cleanPush } from './push';
import { ASKS, ASKS_EACH, type Ask, type Asking, type Clue, askRange, isYes, mayBe } from '../shared/questions';
import { DEFAULTS, MORE_TIME, type Settings, huntersAmong, huntersFor, infectionOn, mayBeLonger, mergeSettings, objectivesFor, playersNeeded, rescueOn, vipOn } from '../shared/settings';
import { TEAM_NAMES, type Team, newTeams } from '../shared/teams';
import {
  type Zone,
  type ZonePlan,
  type ZoneState,
  checkZone,
  circleAt,
  edgeAt,
  inPlay,
  insideBase,
  insideZone,
  offDistance,
  planZone,
  roomiest,
  stepOut,
  stretchPlan,
  zoneStateAt,
} from '../shared/zone';
import { wayRound } from './wayRound';

const PING_HISTORY = 5;
const LOST_AFTER = 60_000;
const HOST_GRACE = 90_000;
/** In a game on poor signal: the same, and how old a position may be for the time outside the zone to go on counting. */
const HOST_GRACE_PATCHY = 300_000;
/** Long enough to find a card, and to type in all of it. */
const HOST_PAYS = 900_000;
const EDGE_FRESH = 10_000;
/** The same game waits this long at the end for hunters with no signal, and this long for the rest once there is word from them. */
const OVERTIME = 60_000;
const ALL_SAID = 5000;
/** Steps a phone kept are five seconds apart. With more than this in between, nobody knows where it was. */
const STEP_BREAK = 15_000;
/** There is no saying how good the GPS was for those, so this is allowed for it, in metres. */
const STEP_VAGUE = 5;
const KEEP_RESULTS = 6 * 3600_000;
const KEEP_IDLE = 24 * 3600_000;
/** In a game that was planned: whoever has not been seen for this long has not come, and the host may be this late. */
const ABSENT_AFTER = 3600_000;
const HOST_LATE = 600_000;
/** How many times at most somebody hears about a planned game while the page is closed. */
const NOTICES = 20;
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
/** Everything of a long evening with a full house, and still small enough to save every few seconds. */
const LOG_KEPT = 500;
/** Steps one phone may add to a round afterwards. A message counts as a few, however short it is. */
const FILL_LIMIT = 8000;
const FILL_LEAST = 40;
/** Bluetooth comes and goes with every turn of a body, so what was heard stays true for this long. */
const HEARD_FRESH = 10_000;
/** Automatic catches: shorter than they take, so that nobody is caught who has already got away. Phones tell every 2 s. */
const GRAB_HEARD = 4000;
/** GPS vaguer than this, in metres, never catches anyone by itself. */
const GRAB_VAGUE = 20;
/** How far things people walk to keep from the edge of an area that is off limits, in metres. */
const CLEAR = 5;
/** Sides do not change any more when there is less than this left to play. */
const SWAP_LAST = 30_000;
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
  /** Became a runner this long after the start, in milliseconds. */
  late?: number;
  online: boolean;
  offlineAt: number;
  gps: Gps;
  battery?: number | null;
  stops?: boolean;
  mute?: boolean;
  /** What their phone sounds like indoors, if not like everyone's. */
  noise?: Noise;
  /** Where to reach their browser until the game begins, and how often that has been done. Nobody else ever sees this. */
  push?: PushTo & { sent: number };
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
  caughtProof: Proof | null;
  tag: string;
  powerups: { ghost: number; decoy: number; scan: number };
  armed: 'ghost' | 'decoy' | null;
  decoyAt: LatLng | null;
  pings: Ping[];
  outsideSince: number | null;
  exposed: boolean;
  /** Where runners have to keep moving: the place they are in, since when, and whether they have been told. `quiet` is while nothing is heard from them. */
  stay: (LatLng & { since: number; told: boolean; quiet: boolean }) | null;
  /** They stayed there for too long, so hunters see them. */
  lingers: boolean;
  misses: number;
  lockedUntil: number;
  saidAt: number;
  mark: Mark | null;
  /** Bots only. */
  target: LatLng | null;
  points: number;
  /** Rounds started as a hunter, so that everyone gets a turn. */
  hunts: number;
  /** Who already had the name they asked for. Most likely that is them, on another phone. */
  like?: string;
  /** Chose to go, or was removed, rather than just losing signal. */
  left?: boolean;
  /** Nothing heard of where they are for a while. */
  lost?: boolean;
  /** Full replay saving defaults on; false means their identity is anonymized and route omitted. */
  archiveConsent?: boolean;
  /** Hunters in a compass-only game. */
  lead: Lead | null;
  /** Objectives they were there for. */
  took: number;
  /** Points from the round that just ended. `points` adds up over all of them. */
  earned?: number;
  wroteAt: number;
  askedAt: number;
  /** Caught, but not for good. `held` is in milliseconds, and `spot` is null until some phone knows where. */
  wait: { spot: LatLng | null; held: number; toldAt: number } | null;
  safeUntil: number;
  /** Runners they were there to set free. */
  rescues: number;
  /** Their phone can use Bluetooth to check catches. */
  witness: boolean;
  /** What a hunter's phone sends out, so that a runner's phone can tell it was there. */
  beacon: string;
  /** Runners: the strongest each hunter was heard lately, by their id. */
  heard: Record<string, { dbm: number; at: number }>;
  /** When a hunter may next say who they caught. */
  claimAfter: number;
  /** Automatic catches: the hunter who is right next to this runner, and when that is a catch. */
  grab: { by: string; at: number } | null;
  /** Kept when teams are off, so that turning them on again changes nothing. -1 has never been in one. */
  team: number;
  /** Hunted at some point in this round, whatever they are now. */
  hunted: boolean;
  /** When they became a hunter or last caught somebody, timed from the start of the round. */
  idle: number;
  /** What is left of the power-ups from the side they are not on. */
  spare: Player['powerups'] | null;
  /** Tag: milliseconds they have been it, and since when they are it now. */
  it: { time: number; since: number | null } | null;
  /** Came into the round after it began. */
  latecomer: boolean;
  warmth: Warmth | null;
  /** Freeze tag: who is right beside them, and for how long, in milliseconds. */
  thaw: { by: string; held: number } | null;
  /** The last of their numbered messages that got here. */
  got?: number;
  /** In a game on poor signal: their phone had gone quiet at the last ping, so they are pinged when it is back. */
  owed?: boolean;
}

/** `held` is in milliseconds here. */
interface Spot extends LatLng {
  id: number;
  until: number;
  held: number;
}

/** A line, and who it was meant for when it was written. Null is everyone, later arrivals too. */
type Kept = Line & { for: string[] | null };

/** One press of a talk button, as long as the same people can hear it. */
export interface Speech extends Omit<Line, 'text' | 'said'> {
  /** Settled while it was said, because by the time there are words for it somebody may have changed sides. */
  for: string[];
  /** The round it belongs to, by when that started. */
  round: number;
}

/** What is kept of someone whose phone was asleep when the next round was set up. */
type Away = Pick<Player, 'id' | 'token' | 'name' | 'points' | 'hunts' | 'team' | 'pin' | 'got' | 'noise' | 'archiveConsent'>;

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
  surprise: GameView['surprise'];
  nextSurprise: number;
  /** So that the same thing does not happen twice in a row. */
  lastSurprise: Surprise | null;
  /** Last zone stage announced, and last one announced as closing. */
  stageSeen: number;
  closingSeen: number;
  winner: Side | null;
  tickedAt: number;
  pause: Pause | null;
  rounds: number;
  away: Away[];
  objectives: { total: number; taken: number; made: number; open: Spot[] } | null;
  /** In a game with questions: where the last ping saw each runner, which nobody is told, and what was asked about it. */
  asking: { at: number; near: number; spots: Record<string, LatLng>; decoys: string[]; clues: Clue[] } | null;
  /** The runner to protect. Kept until the next round, which picks someone else. */
  vip: string | null;
  floor: Floor;
  lines: Kept[];
  lineId: number;
  /** Seconds of sound that went to the speech model, in all rounds together. */
  listened: number;
  /** Timed from the start of the round, like the routes. */
  freed: Freed[];
  /** What happened in this round, timed from its start. */
  log: LogEntry[];
  /** When the clock stood still, and for how long, by the time on the wall. */
  stops: [at: number, by: number][];
  claims: Claim[];
  /** Once time is up in a game on poor signal: hunters without any, and until when the end waits for word from them. */
  overtime: Record<string, number> | null;
  /** What every hunter's beacon in this round starts with. */
  beacons: string;
  houseRules: string;
  /** When the game is, if it was planned for later. 0 once it starts. */
  meetAt: number;
  /** The time that everybody has been reminded of already. */
  reminded: number;
  /** The host is away to pay for this game, and until then nobody takes their place. */
  hostBackBy: number;
  /** As many as there can be. The first `settings.teams` of them play. */
  teams: Team[];
  /** The team that hunts. Until the start, null unless the host picked one. */
  hunting: number | null;
  /** When sides change unless somebody is caught first. 0 is never. */
  swapAt: number;
  /** Who won, in a game where that is no side. */
  winners: string[] | null;
  /** Everyone who changed sides without being caught, timed from the start of the round. */
  turns: { id: string; at: number; role: Role }[];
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
  /** For browsers that do not have the page open. */
  notices: Notice[] = [];
  /** Whoever came back as who they were before, so that the line to their phone goes on as that. */
  returned: { id: string; was: string }[] = [];
  /** Players who need a fresh state when nobody else does. */
  fresh = new Set<string>();
  tracks: Step[] = [];
  /** How much each phone has sent of where it was without signal, so that nobody can fill the storage. */
  private filled = new Map<string, number>();
  /** Whose time outside the zone stands still, because their phone cannot be reached. */
  private unheard = new Set<string>();
  /** Something beyond live positions changed, so everyone needs a fresh state. */
  dirty = false;
  /** Somebody is not where they were. */
  moved = false;
  clearTracks = false;
  /** Players with an account, as far as the room knows. */
  readonly holders = new Set<string>();
  /** While the phones in a lobby are heard one after the other. */
  private tryingUntil = 0;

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
    d.asking ??= null;
    d.vip ??= null;
    d.floor ??= { speakers: [], asking: [] };
    d.lines ??= [];
    d.lineId ??= 0;
    d.listened ??= 0;
    // Whatever was still to come went with the server that was listening.
    for (const l of d.lines) if (l.said) l.said = 'whole';
    d.freed ??= [];
    d.log ??= [];
    d.stops ??= [];
    d.claims ??= [];
    d.overtime ??= null;
    d.beacons ??= '';
    d.teams ??= newTeams();
    d.hunting ??= null;
    d.houseRules ??= '';
    d.meetAt ??= 0;
    d.reminded ??= 0;
    d.hostBackBy ??= 0;
    d.swapAt ??= 0;
    d.winners ??= null;
    d.turns ??= [];
    d.surprise ??= null;
    d.lastSurprise ??= null;
    d.nextSurprise ??= 0;
    for (const p of d.players) {
      p.mark ??= null;
      p.lead ??= null;
      p.stay ??= null;
      p.lingers ??= false;
      p.took ??= p.wroteAt ??= p.askedAt ??= 0;
      p.wait ??= null;
      p.safeUntil ??= p.rescues ??= 0;
      p.claimAfter ??= 0;
      p.caughtProof ??= null;
      p.witness ??= false;
      p.beacon ??= '';
      p.heard ??= {};
      p.grab ??= null;
      p.team ??= -1;
      p.hunted ??= p.startRole === 'hunter';
      p.idle ??= 0;
      p.spare ??= null;
      p.it ??= null;
      p.warmth ??= null;
      p.thaw ??= null;
      p.latecomer ??= false;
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
      surprise: null,
      nextSurprise: 0,
      lastSurprise: null,
      stageSeen: 0,
      closingSeen: 0,
      winner: null,
      tickedAt: now,
      pause: null,
      rounds: 0,
      houseRules: '',
      meetAt: 0,
      reminded: 0,
      hostBackBy: 0,
      away: [],
      objectives: null,
      asking: null,
      vip: null,
      floor: { speakers: [], asking: [] },
      lines: [],
      lineId: 0,
      listened: 0,
      freed: [],
      log: [],
      stops: [],
      claims: [],
      overtime: null,
      beacons: '',
      teams: newTeams(),
      hunting: null,
      swapAt: 0,
      winners: null,
      turns: [],
    };
  }

  get running() {
    return this.d.phase === 'hiding' || this.d.phase === 'active';
  }

  private timeUp(now: number) {
    return this.running && now >= this.d.endsAt;
  }

  /** Whatever is settled once time is up happened before that. */
  private counted(now: number) {
    return this.timeUp(now) ? this.d.endsAt : now;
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

  /** Whether they have nothing to hide from each other. Two teams of runners are after the same prize. */
  private together(a: Player, b: Player): boolean {
    const side = this.side(a);
    return side === this.side(b) && (side === 'out' || this.mates(a, b));
  }

  private mates(a: Player, b: Player): boolean {
    return !this.d.settings.teams || a.team === b.team;
  }

  private tell(event: GameEvent, who: (p: Player) => boolean = () => true) {
    for (const p of this.d.players) if (!p.bot && who(p)) this.outbox.push({ to: p.id, event });
  }

  /** Writes it down for afterwards. Nobody gets to see it before the round is over. */
  private note(what: Happening, now: number) {
    const { d } = this;
    // A pause is no time at all.
    if (d.log.length < LOG_KEPT) d.log.push({ ...what, at: this.counted(d.pause?.at ?? now) - d.startedAt });
  }
  /** Signal can come and go all game long, and must not crowd out what people look for. */
  private noteSignal(p: Player, lost: boolean, now: number) {
    const { log } = this.d;
    if (!p.fix || p.bot || p.role === 'out' || log.length >= LOG_KEPT / 2) return;
    if (!lost) {
      const last = log.findLast((e) => (e.kind === 'quiet' || e.kind === 'heard') && e.id === p.id);
      if (last?.kind === 'quiet') this.note({ kind: 'heard', id: p.id }, now);
      return;
    }
    // It takes a while to be sure, and other things may have happened since they were last heard.
    const at = Math.max(0, this.played(p.fix.at));
    log.splice(log.findLastIndex((e) => e.at <= at) + 1, 0, { kind: 'quiet', id: p.id, at });
  }

  /** To those who asked to hear about a planned game. Whoever has the page open sees no notification. */
  private notice(what: { kind: 'meet' | 'soon'; at: number } | { kind: 'now' | 'began' }, worth: number, but: string, players = this.d.players) {
    const { code, hostId } = this.d;
    const note = { ...what, code, host: this.player(hostId)?.name ?? '' };
    for (const { id, push } of players) {
      // A host who cannot make up their mind should not ring somebody's phone all day.
      if (!push || id === but || push.sent >= NOTICES) continue;
      push.sent++;
      const { sent, ...to } = push;
      this.notices.push({ id, to, note, ttl: Math.ceil(worth / 1000) });
    }
  }

  /** How far into the round a moment was. A pause is no time at all, so all of it is the moment it began. */
  private played(when: number): number {
    const { startedAt, stops } = this.d;
    const at = stops.find(([at, by]) => when >= at && when < at + by)?.[0] ?? when;
    return at - startedAt + stops.reduce((sum, [from, by]) => (from >= at ? sum + by : sum), 0);
  }

  // ---- joining and leaving -------------------------------------------------

  join(name: string, hostKey: string | undefined, now: number): Player {
    const asked = cleanName(name);
    const p = this.newPlayer(this.freeName(asked), false);
    if (!this.d.practice) p.like = this.named(asked)?.id;
    return this.enter(p, hostKey, now);
  }

  private named = (name: string) => this.d.players.find((p) => !p.bot && !p.left && p.name.toLowerCase() === name.toLowerCase());

  /** Somebody with an account comes in on another phone under the name they have here, while the one they had is gone. */
  backAs(name: string, mine: (id: string) => boolean, now: number): Player | null {
    const asked = cleanName(name);
    const here = this.named(asked);
    // Cleared away after a round, because their phone was off.
    const asleep = !here && this.d.away.find((a) => mine(a.id) && a.name.toLowerCase() === asked.toLowerCase());
    const old = asleep ? this.comeBack(asleep.token, now) : here && mine(here.id) && !here.online ? here : null;
    if (!old) return null;
    this.changePhone(old, this.newPlayer('', false), now);
    return old;
  }

  private alike() {
    const alike = this.d.players.flatMap((p) => {
      const old = this.before(p);
      return old ? [{ id: p.id, was: old.id }] : [];
    });
    return alike.length ? { alike } : null;
  }

  /** Who somebody new probably is. Only for as long as that one is gone, and they have no side of their own yet. */
  private before(p: Player): Player | null {
    const fresh = this.d.phase === 'lobby' || (this.running && p.role === 'out' && p.startRole === 'out' && !this.referee(p));
    const old = p.like && p.online && fresh ? this.player(p.like) : null;
    return old && !old.online && !old.left ? old : null;
  }

  /** They go on as who they were: the same side, points and code. */
  private comeBackAs(p: Player, old: Player, now: number) {
    const { d } = this;
    d.players = d.players.filter((q) => q !== p);
    this.offFloor(p.id);
    if (d.hostId === p.id) d.hostId = old.id;
    for (const l of d.lines) {
      if (l.from === p.id) l.from = old.id;
      l.for = l.for?.map((id) => (id === p.id ? old.id : id)) ?? null;
    }
    this.returned.push({ id: p.id, was: old.id });
    this.changePhone(old, p, now);
  }

  /** What belongs to a phone and not to a person, its key above all: the old one does not get back in with the one it had. */
  private changePhone(old: Player, { token, got, gps, battery, stops, mute, witness, push }: Player, now: number) {
    Object.assign(old, { token, got, gps, battery, stops, mute, witness, push: push ?? old.push });
    this.setOnline(old.id, true, now);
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
    this.seat();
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
      caughtProof: null,
      tag: '',
      powerups: { ghost: 0, decoy: 0, scan: 0 },
      armed: null,
      decoyAt: null,
      pings: [],
      outsideSince: null,
      exposed: false,
      stay: null,
      lingers: false,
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
      witness: false,
      beacon: '',
      heard: {},
      claimAfter: 0,
      grab: null,
      team: -1,
      hunted: false,
      idle: 0,
      spare: null,
      it: null,
      latecomer: false,
      warmth: null,
      thaw: null,
      archiveConsent: !bot,
    };
  }

  private freeName(name: string) {
    // Whoever left during a game is still listed. Most likely this is them again.
    const taken = new Set(this.d.players.filter((p) => !p.left).map((p) => p.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; ; i++) {
      const next = `${cut(name, NAME_LENGTH - 3)} ${i}`;
      if (!taken.has(next.toLowerCase())) return next;
    }
  }

  setOnline(id: string, online: boolean, now: number) {
    const p = this.player(id);
    // Whoever left, or was removed, comes back as somebody new.
    if (!p || p.left) return;
    if (online) this.heardFrom(p, now);
    if (p.online === online) return;
    p.online = online;
    p.offlineAt = online ? 0 : now;
    // The host left while everyone else's phone was asleep.
    const host = this.player(this.d.hostId);
    if (online && (!host || host.left)) this.passHost('');
    this.changed(now);
  }

  /** There is word from them, whichever way it came. */
  heardFrom(p: Player, now: number) {
    // Without a line that stays open, but not gone.
    if (!p.online) p.offlineAt = now;
    // What they did without signal comes with it, or right behind it.
    const { overtime } = this.d;
    if (overtime?.[p.id]) overtime[p.id] = Math.min(overtime[p.id], now + ALL_SAID);
  }

  leave(id: string, now: number) {
    const { d } = this;
    const p = this.player(id);
    if (!p || p.left) return;
    this.tell({ kind: 'left', id, name: p.name }, (q) => q.id !== id);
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
        if (p.role !== 'out' || p.wait) this.note({ kind: 'left', id }, now);
        // Nobody has to answer someone who has gone, also not while the clock stands still.
        for (const c of d.claims.filter((q) => q.by === id)) this.settle(c, null, now);
        if (p.role === 'runner') this.takeOut(p, null, 'left', now, null, 'out');
        else p.role = 'out';
        p.wait = p.thaw = null;
        p.tag = '';
      }
    }
    this.checkWin(now);
    if (d.hostId === id) this.passHost(id);
    this.changed(now);
  }

  private passHost(from: string) {
    const here = this.d.players.filter((p) => p.id !== from && p.online && !p.bot);
    // Never a latecomer while the game is on: the host can give out sides, and so see people.
    const next = here.find((p) => this.insider(p)) ?? (this.running ? null : here[0]);
    if (!next) return;
    this.setHost(next.id);
    this.tell({ kind: 'host', id: next.id });
  }

  /** It takes a pass, and the page to pay on is another one. */
  goesToPay(now: number) {
    this.d.hostBackBy = now + HOST_PAYS;
    this.dirty = true;
  }

  private setHost(id: string) {
    const { d } = this;
    d.hostId = id;
    d.hostBackBy = 0;
    // They no longer have to ask. Everyone else who did is now asking them.
    d.floor.asking = d.floor.asking.filter((a) => a !== id);
  }

  // ---- messages --------------------------------------------------------------

  handle(id: string, m: ClientMsg & Pick<Sent, 'when'>, now: number) {
    const p = this.player(id);
    if (!p) return;
    const { d } = this;
    d.touchedAt = now;
    this.heardFrom(p, now);
    const host = () => {
      if (d.hostId !== id) throw new Refused('Only the host can do that.');
    };
    const lobby = () => {
      if (d.phase !== 'lobby') throw new Refused('The game has already started.');
    };

    /** Once time is up there is nothing left to do but settle who was caught before it was. */
    const playing = (settling = false) => {
      if (d.pause) throw new Refused('The game is paused.');
      if (!settling && this.timeUp(now)) throw new Refused('Time is up.');
    };
    /** Done before time was up, and only here now because there was no signal. */
    const inTime = d.settings.patchy && Number.isFinite(m.when) && m.when! <= d.endsAt;

    switch (m.t) {
      case 'loc':
        return this.locate(p, m, now);
      case 'gps':
        if (m.gps !== 'ok' && m.gps !== 'denied' && m.gps !== 'none') return;
        if (p.gps === m.gps) return;
        p.gps = m.gps;
        break;
      case 'battery': {
        const low = Number.isInteger(m.low) && m.low! >= 0 && m.low! <= LOW_BATTERY ? m.low : null;
        if (low === (p.battery ?? null)) return;
        p.battery = low;
        break;
      }
      case 'stops':
        if (!!p.stops === (m.on === true)) return;
        p.stops = m.on === true;
        break;
      case 'mute':
        if (!!p.mute === (m.on === true)) return;
        p.mute = m.on === true;
        break;
      case 'try': {
        host();
        lobby();
        // One phone at a time, or nobody knows which one they do not hear.
        if (!d.settings.indoors || now < this.tryingUntil) return;
        const order = d.players.filter((q) => q.online && !q.bot && !this.referee(q)).map((q) => q.id);
        this.tryingUntil = now + order.length * TRY_EVERY;
        this.tell({ kind: 'try', order });
        return;
      }
      case 'archive':
        // Whoever came late never saw the lobby, and may choose until they have a side.
        if (!this.running || p.startRole !== 'out') lobby();
        if (p.bot || (p.archiveConsent !== false) === (m.on === true)) return;
        p.archiveConsent = m.on === true;
        break;
      case 'noise': {
        lobby();
        const noise = NOISES.find((it) => it === m.noise);
        if (!noise || noise === (p.noise ?? NOISES[0])) return;
        if (noise === NOISES[0]) delete p.noise;
        else p.noise = noise;
        break;
      }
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
        // Nobody knows how poor the signal is until they are out there.
        if (this.running && Object.keys(m.patch ?? {}).join() === 'patchy') {
          d.settings = mergeSettings(d.settings, m.patch);
          break;
        }
        lobby();
        this.change(m.patch);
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
        if (!q || !['auto', 'hunter', 'runner', 'referee'].includes(m.pin)) return;
        if (m.pin === 'referee' && d.practice) return;
        q.pin = m.pin;
        break;
      }
      case 'team': {
        if (m.id !== id) host();
        lobby();
        const q = this.player(m.id);
        if (!q || !this.isTeam(m.team)) return;
        q.team = m.team;
        break;
      }
      case 'shuffle':
        host();
        lobby();
        if (!d.settings.teams) return;
        this.shuffle();
        break;
      case 'hunting':
        host();
        lobby();
        if (!this.isTeam(m.team)) return;
        d.hunting = m.team;
        break;
      case 'teamName': {
        lobby();
        if (!this.isTeam(m.team)) return;
        if (p.team !== m.team) host();
        const name = typeof m.name === 'string' && m.name.trim() ? cleanName(m.name) : TEAM_NAMES[m.team];
        if (this.teams.some((t, i) => i !== m.team && t.name.toLowerCase() === name.toLowerCase())) throw new Refused('There is already a team called that.');
        d.teams[m.team].name = name;
        break;
      }
      case 'houseRules': {
        host();
        lobby();
        const text = d.practice ? '' : cleanLine(m.text, HOUSE_RULES_LENGTH);
        if (text === d.houseRules) return;
        d.houseRules = text;
        if (text) this.tell({ kind: 'houseRules' }, (q) => q.id !== id);
        break;
      }
      case 'meet': {
        host();
        lobby();
        if (d.practice || !Number.isFinite(m.at) || m.at === d.meetAt) return;
        if (m.at !== 0 && m.at <= now) throw new Refused('That time has passed.');
        if (m.at > now + PLAN_AHEAD) throw new Refused('Pick a day within a month.');
        d.meetAt = Math.round(m.at);
        this.tell({ kind: 'meet', at: d.meetAt }, (q) => q.id !== id);
        // This soon, one message says it all.
        if (d.meetAt - now <= SOON) d.reminded = d.meetAt;
        this.notice(d.meetAt ? { kind: 'meet', at: d.meetAt } : { kind: 'now' }, d.meetAt ? d.meetAt - now : SOON, id);
        break;
      }
      case 'remind': {
        lobby();
        if (d.practice || p.bot) return;
        const to = m.to && cleanPush(m.to);
        if (m.to && !to) throw new Refused('Your browser cannot be reached when this page is closed.');
        if (to) p.push = { ...to, sent: p.push?.sent ?? 0 };
        else delete p.push;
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
      case 'host': {
        host();
        const q = this.player(m.id);
        if (!q || q.bot || q === p) return;
        if (!q.online || q.left) throw new Refused(`${q.name} is not here just now, so they cannot be the host.`);
        // They could give themselves a side, and see people.
        if (this.running && !this.insider(q)) throw new Refused(`Give ${q.name} a side first.`);
        this.setHost(q.id);
        this.tell({ kind: 'host', id: q.id });
        break;
      }
      case 'same': {
        host();
        const q = this.player(m.id);
        const old = q && this.before(q);
        if (!old) return;
        if (m.yes === true) this.comeBackAs(q, old, now);
        else delete q.like;
        break;
      }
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
      case 'longer': {
        host();
        // Once time is up it only waits for word from phones without signal.
        if (!this.running || this.timeUp(now)) return;
        if (!mayBeLonger(d)) throw new Refused('This is as long as a game can be.');
        const end = d.endsAt + MORE_TIME * 60_000;
        // Nothing has moved since the game was stopped.
        const at = d.pause?.at ?? now;
        if (d.plan) stretchPlan(d.plan, at, d.endsAt, end);
        d.endsAt = end;
        // There was no time left for it.
        if (!d.swapAt) this.restartSwap(at);
        this.tell({ kind: 'longer', id });
        this.note({ kind: 'longer', id }, now);
        break;
      }
      case 'again':
        host();
        if (d.phase !== 'ended') return;
        this.reset();
        break;
      case 'pause': {
        if (!this.running || !this.insider(p)) return;
        const help = m.help === true;
        if (!help && !this.referee(p)) host();
        if (d.pause && (!help || d.pause.help.includes(id))) return;
        d.pause ??= { at: now, by: id, help: [] };
        if (help) d.pause.help.push(id);
        this.tell({ kind: 'paused', id, help });
        this.note({ kind: 'paused', id, help }, now);
        break;
      }
      case 'ok':
        if (!d.pause?.help.includes(id)) return;
        d.pause.help = d.pause.help.filter((h) => h !== id);
        this.tell({ kind: 'ok', id });
        break;
      case 'carryOn':
        if (!this.referee(p)) host();
        if (!d.pause) return;
        this.unpause(now);
        this.tell({ kind: 'resumed' });
        this.note({ kind: 'resumed' }, now);
        break;
      case 'catch':
        playing(true);
        this.tryCatch(p, m.tag, now, inTime);
        break;
      case 'caught':
        playing(!!this.claimOn(p) || inTime);
        if (d.phase !== 'active' || p.role !== 'runner') return;
        if (now < p.safeUntil) throw new Refused(`You cannot be caught for another ${secondsTo(p.safeUntil, now)}.`);
        this.takeOut(p, this.player(this.claimOn(p)?.by ?? '') ?? this.caughtByWhom(p, m.by), 'tag', now, 'yes');
        break;
      case 'free':
        playing();
        this.free(p, m.tag, now);
        break;
      case 'claim':
        playing(inTime);
        this.claim(p, m.id, now);
        break;
      case 'answer': {
        playing(true);
        const c = d.claims.find((q) => q.id === id && q.by === m.by && !q.judge);
        if (!c) return;
        if (m.yes === true) this.settle(c, 'yes', now);
        else this.doubt(c, 'no', now);
        break;
      }
      case 'judge': {
        playing(true);
        const c = d.claims.find((q) => q.id === m.id && q.by === m.by && q.judge === id);
        if (!c) return;
        this.settle(c, m.yes === true ? 'judge' : null, now);
        break;
      }
      case 'witness':
        if (p.witness === (m.on === true)) return;
        p.witness = !p.witness;
        break;
      case 'heard':
        return this.hear(p, m.heard, now);
      case 'ghost':
        playing();
        this.spend(p, 'ghost');
        p.armed = 'ghost';
        break;
      case 'decoy': {
        playing();
        const at = m.at;
        if (!at || !Number.isFinite(at.lat) || !Number.isFinite(at.lng) || !d.plan) return;
        // Where the ping will say it is.
        const spot = { lat: round(at.lat), lng: round(at.lng) };
        if (offDistance(d.plan.base, spot) < 0) throw new Refused('That is off limits. Put the decoy somewhere else.');
        if (!insideZone(zoneStateAt(d.plan, now), spot, now)) {
          throw new Refused('Put the decoy inside the zone.');
        }
        this.spend(p, 'decoy');
        p.armed = 'decoy';
        p.decoyAt = spot;
        break;
      }
      case 'scan':
        playing();
        if (d.phase !== 'active' || p.role !== 'hunter') return;
        if (p.powerups.scan < 1) throw new Refused('No scans left.');
        p.powerups.scan--;
        this.tell({ kind: 'scan', id });
        this.note({ kind: 'scan', id }, now);
        if (d.settings.indoors) this.squeak(now);
        else this.ping(now);
        break;
      case 'question':
        playing();
        this.answer(p, m.ask, now);
        break;
      case 'say': {
        // Checked against the sender's own side, so a call can only be one of theirs.
        const side = this.side(p);
        if (!this.running || side === 'out' || typeof m.what !== 'string' || !Object.hasOwn(SAYINGS[side], m.what)) return;
        if (now - p.saidAt < SAY_EVERY) return;
        p.saidAt = now;
        const what: Saying = m.what;
        return this.tell({ kind: 'said', id, what }, (q) => this.together(p, q) && q.id !== id);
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
        this.tell({ kind: 'marked', id }, (q) => this.together(p, q) && q.id !== id);
        break;
      }
      case 'text':
        return this.write(p, m.to, m.text, now, Number.isFinite(m.when) ? now - m.when! : 0);
      case 'ask': {
        const { asking, speakers } = d.floor;
        if (m.on !== true) {
          if (!asking.includes(id) && !speakers.includes(id)) return;
          this.offFloor(id);
          break;
        }
        if (!this.barred(p, 'all') || asking.includes(id)) return;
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
    if (to === 'team') return !this.running ? 'Your team can talk once the game starts.' : this.referee(p) ? 'A referee is on no side. Talk to everyone instead.' : null;
    return hostId === p.id || this.referee(p) || floor.speakers.includes(p.id) ? null : 'Ask the host first if you want to talk to everyone.';
  }

  /** The one place that decides whose words reach whom. Asked again for every bit of sound. */
  reaches(from: Player, to: Channel, q: Player): boolean {
    if (from.id === q.id || q.bot) return false;
    // Somebody who only has the code is on nobody's side.
    return to === 'all' || (this.running && !this.referee(from) && !this.referee(q) && this.together(from, q) && this.tookPart(q) === this.tookPart(from));
  }

  /** True if they were on it. */
  private offFloor(id: string): boolean {
    const { floor } = this.d;
    const was = floor.speakers.includes(id) || floor.asking.includes(id);
    floor.speakers = floor.speakers.filter((s) => s !== id);
    floor.asking = floor.asking.filter((s) => s !== id);
    return was;
  }

  /** `now` is when they wrote it, however long it then took to get here. */
  private write(p: Player, to: Channel, said: unknown, got: number, waited: number) {
    const { d } = this;
    if (to !== 'team' && to !== 'all') return;
    const text = cleanLine(said);
    if (!text) return;
    const barred = this.barred(p, to);
    if (barred) throw new Refused(barred);
    // Everything is on its way for a moment, and phones do not know the time to the millisecond.
    const late = waited < 1000 ? 0 : Math.min(waited, LONGEST_WAIT * 1000);
    const now = got - late;
    const wroteAt = Math.max(p.wroteAt, now - WRITE_BURST) + WRITE_EVERY;
    if (wroteAt > now) throw new Refused('Not so fast. Wait a moment, then send it again.');
    p.wroteAt = wroteAt;
    const line: Line = { id: ++d.lineId, from: p.id, name: p.name, to, text, at: now, ...(late && { late }) };
    const readers = this.readers(p, to);
    d.lines = newest([...d.lines, { ...line, for: to === 'all' ? null : readers }]);
    for (const id of readers) this.post.push({ to: id, line });
  }

  /** Themselves, and everyone their words reach, with or without signal just now. */
  private readers(p: Player, to: Channel): string[] {
    return this.d.players.filter((q) => q === p || this.reaches(p, to, q)).map((q) => q.id);
  }

  /** What somebody has begun to say. Not a line until there are words for it. */
  speech(p: Player, to: Channel, now: number): Speech {
    return { id: 0, from: p.id, name: p.name, to, at: now, for: this.readers(p, to), round: this.d.startedAt };
  }

  /** Whether the same people still hear it. If not, the rest is a line of its own, for others. */
  sameEars(s: Speech, p: Player): boolean {
    return s.for.join() === this.readers(p, s.to).join();
  }

  /** The next words of it, or none and only that it is `over`. They go to whoever could hear them, and nobody else. */
  writeDown(s: Speech, words: string, over: boolean) {
    const { d } = this;
    // The sides were drawn again in the meantime, and what was said to one of the old ones is gone.
    if (s.to === 'team' && s.round !== d.startedAt) return;
    const was = d.lines.find((l) => l.id === s.id);
    if (s.id ? !was : !cleanLine(words)) return;
    s.id ||= ++d.lineId;
    const { round: _, for: readers, ...rest } = s;
    const line: Line = { ...rest, text: cleanLine(`${was?.text ?? ''} ${words}`, SAID_LENGTH), said: over ? 'whole' : 'part' };
    const kept = { ...line, for: readers };
    d.lines = was ? d.lines.map((l) => (l === was ? kept : l)) : newest([...d.lines, kept]);
    for (const id of readers) this.post.push({ to: id, line });
  }

  /** Every line kept that was meant for this player when it was written, whatever side they are on now. */
  linesFor(p: Player): Line[] {
    return this.d.lines.filter((l) => !l.for || l.for.includes(p.id)).map(({ for: _, ...line }) => line);
  }

  private spend(p: Player, kind: 'ghost' | 'decoy') {
    if (!this.running) throw new Refused('The game is over.');
    if (p.role !== 'runner') throw new Refused('Only runners can use that.');
    if (p.armed) throw new Refused('You already have one ready for the next ping.');
    if (p.powerups[kind] < 1) throw new Refused('None left.');
    p.powerups[kind]--;
  }

  private changed(now: number) {
    this.d.touchedAt = now;
    this.dirty = true;
  }

  // ---- teams -------------------------------------------------------------------

  /** The ones that play. None in a game without teams. */
  private get teams(): Team[] {
    return this.d.teams.slice(0, this.d.settings.teams);
  }

  private isTeam(n: unknown): n is number {
    return Number.isInteger(n) && !!this.teams[n as number];
  }

  private members(team: number): Player[] {
    return this.d.players.filter((p) => p.team === team && !p.left && !this.referee(p));
  }

  /** The smallest of these teams, and the first of those that are level. */
  private smallest(from = this.teams.map((_, i) => i)): number {
    const sizes = from.map((i) => this.members(i).length);
    return from[sizes.indexOf(Math.min(...sizes))];
  }

  /** Nobody is ever without a team in a game that has them. */
  private seat() {
    if (!this.d.settings.teams) return;
    for (const p of this.d.players) if (!this.isTeam(p.team)) p.team = this.smallest();
  }

  private change(patch: unknown) {
    const { d } = this;
    const before = d.settings.teams;
    d.settings = mergeSettings(d.settings, patch);
    // Nobody can find a bot in a house.
    if (d.practice && d.settings.indoors) d.settings = mergeSettings(d.settings, { indoors: false });
    if (d.settings.teams === before) return;
    this.newScore();
    this.seat();
    // One more team has nobody in it yet. Whoever came last to the biggest moves, until they are level.
    while (d.settings.teams) {
      const teams = this.teams.map((_, i) => this.members(i));
      const biggest = teams.reduce((a, b) => (b.length > a.length ? b : a));
      const smallest = this.smallest();
      if (biggest.length - teams[smallest].length < 2) break;
      biggest.at(-1)!.team = smallest;
    }
  }

  private shuffle() {
    const pool = this.d.players.filter((p) => !this.referee(p));
    for (let i = 0; pool.length; i++) {
      const [p] = pool.splice(Math.floor(this.random() * pool.length), 1);
      p.team = i % this.d.settings.teams;
    }
    this.newScore();
  }

  /** These are not the teams that earned the old one. */
  private newScore() {
    this.d.hunting = null;
    for (const t of this.d.teams) t.points = t.hunts = 0;
  }

  /** The team whose turn it is: the one that has hunted least. An empty one, or one whose phones are all asleep, has to wait. */
  private nextToHunt(): number {
    const all = this.teams.map((_, i) => i);
    const awake = all.filter((i) => this.members(i).some((p) => p.online));
    const from = awake.length ? awake : all;
    return from.reduce((best, i) => (this.d.teams[i].hunts < this.d.teams[best].hunts ? i : best));
  }

  /** What each earned in this round goes to their team, which hunted or did not. */
  private scoreTeams(earned: Map<Player, number>) {
    const { d } = this;
    if (!d.settings.teams) return;
    for (const [p, points] of earned) if (d.teams[p.team]) d.teams[p.team].points += points;
    if (d.hunting !== null) d.teams[d.hunting].hunts++;
    if (d.winner !== 'hunters') return;
    const ran = d.players.filter((p) => p.startRole === 'runner' && p.caughtAt !== null);
    if (new Set(ran.map((p) => p.team)).size < 2) return;
    d.teams[ran.reduce((a, b) => (b.caughtAt! > a.caughtAt! ? b : a)).team].points += LAST_TEAM;
  }

  // ---- match flow ------------------------------------------------------------

  /** Why the host cannot start now, or null if they can. Leaves the game unchanged. */
  /** Whether somebody who is in a game that was planned has not come to it. It starts without them. */
  private absent(p: Player, now: number): boolean {
    return !!this.d.meetAt && !p.bot && !p.online && now - p.offlineAt > ABSENT_AFTER;
  }

  startBlocker(now: number): string | null {
    const { d } = this;
    if (!d.zone && !d.settings.indoors) return 'Set the zone first.';
    const here = d.players.filter((p) => !this.absent(p, now));
    const playing = here.filter((p) => !this.referee(p));
    const least = playersNeeded(d.settings);
    if (playing.length < least) return playing.length < here.length ? `You need at least ${least} players besides the referee.` : `You need at least ${least} players${here.length < d.players.length ? ' who are here' : ''}.`;
    if (d.settings.teams) {
      const team = d.hunting ?? this.nextToHunt();
      const hunters = this.members(team).filter((p) => here.includes(p));
      const { name } = d.teams[team];
      if (!hunters.length) return `Nobody is in ${name}. Pick another team to hunt.`;
      if (hunters.length === playing.length) return `Everyone is in ${name}. Someone has to run.`;
      return null;
    }
    const hunters = huntersAmong(d.settings, playing.map((p) => p.pin));
    if (!hunters) return this.nobody('hunter');
    if (hunters === playing.length) return this.nobody('runner');
    return null;
  }

  private nobody(role: 'hunter' | 'runner'): string {
    const { play } = this.d.settings;
    if (play === 'tag') return role === 'hunter' ? 'Everyone is set to run. Somebody has to be it.' : 'Everyone is set to be it. Somebody has to run.';
    if (play === 'sardines') return role === 'hunter' ? 'Everyone is set to hide. Somebody has to look.' : 'Everyone is set to look. Somebody has to hide.';
    return role === 'hunter' ? 'Everyone is set as a runner. Pick a hunter.' : 'Everyone is set as a hunter. Pick a runner.';
  }

  start(now: number) {
    const { d } = this;
    const blocker = this.startBlocker(now);
    if (blocker) throw new Refused(blocker);
    const asked = d.players.filter((p) => p.push);
    // They can still come back, like anyone else who is late.
    this.putAside(d.players.filter((p) => this.absent(p, now)));
    d.meetAt = d.hostBackBy = 0;
    const playing = d.players.filter((p) => !this.referee(p));

    const hunters = d.settings.teams ? this.huntingTeam(playing.length) : this.pickHunters(playing.length);
    if (hunters.size === playing.length) throw new Refused(this.nobody('runner'));

    const s = d.settings;
    d.phase = 'hiding';
    d.startedAt = now;
    d.hideUntil = now + s.headStart * 1000;
    d.endsAt = d.hideUntil + s.duration * 60_000;
    d.nextPing = d.hideUntil + s.pingEvery * 1000;
    d.plan = s.indoors ? null : planZone(
      d.zone!,
      d.hideUntil,
      d.endsAt,
      { stages: s.shrinks, finalPct: s.finalPct, wander: s.wander },
      this.random,
    );
    d.swapAt = 0;
    d.winners = null;
    d.turns = [];
    d.drop = null;
    d.nextDrop = d.hideUntil + this.dropEvery;
    d.surprise = d.lastSurprise = null;
    d.nextSurprise = s.surprises ? d.hideUntil + this.untilSurprise() : 0;
    d.stageSeen = 0;
    d.closingSeen = 0;
    d.winner = null;
    d.tickedAt = now;
    const total = objectivesFor(s);
    d.objectives = total ? { total, taken: 0, made: 0, open: [] } : null;
    this.openObjectives(now);
    d.asking = null;
    d.freed = [];
    d.log = [];
    d.stops = [];
    this.filled.clear();
    d.claims = [];
    d.overtime = null;
    this.clearTracks = true;
    this.tracks = [];
    d.beacons = crypto.randomUUID().slice(0, -8);
    for (const p of d.players) {
      p.beacon = this.newBeacon(p);
      p.role = p.startRole = !playing.includes(p) ? 'out' : hunters.has(p.id) ? 'hunter' : 'runner';
      delete p.late;
      p.powerups = this.kit(p.role);
      p.spare = null;
      p.hunted = p.role === 'hunter';
      p.idle = 0;
      p.latecomer = false;
      p.it = s.play === 'tag' && p.role !== 'out' ? { time: 0, since: null } : null;
      delete p.owed;
      p.tag = p.role === 'runner' ? this.freeTag() : '';
      p.fix = p.bot ? { ...this.randomSpot(now), acc: 5, at: now } : null;
    }
    d.vip = vipOn(s) ? this.pickVip() : null;
    if (d.vip) this.note({ kind: 'vip', id: d.vip }, now);
    this.tell({ kind: 'started' });
    this.notice({ kind: 'began' }, SOON, d.hostId, asked);
    for (const p of asked) delete p.push;
    this.changed(now);
  }

  /** The power-ups each side starts with. There is no map to put a decoy on indoors. */
  private kit(role: Role): Player['powerups'] {
    const { powerups: n, indoors } = this.d.settings;
    return { ghost: role === 'runner' ? n : 0, decoy: role === 'runner' && !indoors ? n : 0, scan: role === 'hunter' ? n : 0 };
  }

  /** Never the same one twice in a row, and nobody whose page is closed, unless there is no one else. */
  private pickVip(): string | null {
    let from = this.having('runner');
    for (const fits of [(p: Player) => p.online, (p: Player) => p.id !== this.d.vip]) if (from.some(fits)) from = from.filter(fits);
    return from[Math.floor(this.random() * from.length)]?.id ?? null;
  }

  private huntingTeam(playing: number): Set<string> {
    const { d } = this;
    const team = d.hunting ?? this.nextToHunt();
    const hunters = this.members(team);
    const { name } = d.teams[team];
    if (!hunters.length) throw new Refused(`Nobody is in ${name}. Pick another team to hunt.`);
    if (hunters.length === playing) throw new Refused(`Everyone is in ${name}. Someone has to run.`);
    d.hunting = team;
    return new Set(hunters.map((p) => p.id));
  }

  private pickHunters(playing: number): Set<string> {
    const { d } = this;
    const hunters = new Set(d.players.filter((p) => p.pin === 'hunter').map((p) => p.id));
    const pool = d.players.filter((p) => p.pin === 'auto');
    const want = huntersFor(d.settings, playing);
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
    if (!hunters.size) throw new Refused(this.nobody('hunter'));
    return hunters;
  }

  /** The same for everyone up to the last 8 digits, so that a phone can listen for all of them as one. */
  private newBeacon(p: Player) {
    // Whoever came back on another phone is no longer on the list twice, so a place on it can have been somebody else's.
    for (let n = this.d.players.indexOf(p) + 1; ; n++) {
      const beacon = this.d.beacons + n.toString(16).padStart(8, '0');
      if (!this.d.players.some((q) => q !== p && q.beacon === beacon)) return beacon;
    }
  }

  private freeTag() {
    for (;;) {
      const tag = String(Math.floor(this.random() * 10_000)).padStart(4, '0');
      if (!this.d.players.some((p) => p.tag === tag)) return tag;
    }
  }

  /** Whether this round may go in somebody's account, if they have one. */
  static keeps(p: Player) {
    return !p.bot && p.archiveConsent !== false && p.startRole !== 'out';
  }
  private savedFor(p: Player) {
    return this.d.phase === 'ended' && !this.d.practice && Game.keeps(p) && this.holders.has(p.id);
  }

  /** Takes them off the list, and keeps what they need to come back to it. */
  private putAside(gone: Player[]) {
    const { d } = this;
    d.players = d.players.filter((p) => !gone.includes(p));
    d.away = [...gone, ...d.away]
      .slice(0, MAX_PLAYERS)
      .map(({ id, token, name, points, hunts, team, pin, got, noise, archiveConsent }) => ({ id, token, name, points, hunts, team, pin, got, noise, archiveConsent }));
  }

  private reset() {
    const { d } = this;
    // Everybody is it sooner or later in tag, so only the one who began counts there.
    for (const p of d.players) if (p.hunted || (p.startRole === 'hunter' && d.settings.play !== 'tag')) p.hunts++;
    this.putAside(d.players.filter((p) => !p.online && !p.bot && !p.left));
    d.phase = 'lobby';
    d.plan = null;
    d.drop = null;
    d.objectives = d.asking = null;
    d.claims = [];
    d.overtime = null;
    d.hunting = null;
    // Sides are drawn again, so what was said to a side goes.
    d.lines = d.lines.filter((l) => l.to === 'all');
    d.winner = null;
    d.winners = null;
    d.turns = [];
    d.startedAt = d.hideUntil = d.endsAt = d.endedAt = d.nextPing = d.swapAt = 0;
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
        witness: p.witness,
        battery: p.battery,
        stops: p.stops,
        mute: p.mute,
        noise: p.noise,
        archiveConsent: p.archiveConsent,
        team: p.team,
        got: p.got,
      }));
    this.clearTracks = true;
    this.tracks = [];
  }

  /** Moves the clock on. Safe to call late, early or twice. */
  advance(now: number) {
    const { d } = this;
    if (now >= this.hostGoneAt) {
      const before = d.hostId;
      this.passHost(before);
      if (d.hostId !== before) this.dirty = true;
    }
    if (d.phase === 'lobby' && d.meetAt !== d.reminded && now >= d.meetAt - SOON) {
      if (now < d.meetAt) this.notice({ kind: 'soon', at: d.meetAt }, d.meetAt - now, '');
      d.reminded = d.meetAt;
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
      this.note({ kind: 'released' }, now);
      this.restartSwap(d.hideUntil);
      this.dirty = true;
    }
    if (d.phase !== 'active') return;
    this.clockIt(now);

    if (this.timeUp(now)) {
      this.standStill();
      // Nobody gets away by leaving a hunter's question open until the clock runs out.
      this.moveClaims(now);
      // Runners who had a job to do have not done it.
      if (this.running && !this.awaitsWord(now) && !d.claims.length) this.end(d.objectives ? 'hunters' : 'runners', now);
      return;
    }

    if (d.settings.indoors) return this.advanceIndoors(dt * 1000, now);
    for (const p of d.players) {
      const lost = p.role !== 'out' && (!p.fix || now - p.fix.at > LOST_AFTER);
      if (lost === !!p.lost) continue;
      p.lost = lost;
      this.dirty = true;
      this.noteSignal(p, lost, now);
    }

    this.moveSwap(now);
    if (now >= d.nextPing) {
      if (d.surprise?.what === 'fog') this.skipPing();
      else this.ping(now);
      this.planPing(now);
    }
    this.announceZone(now);
    this.moveDrops(now);
    this.moveSurprises(now);
    this.moveObjectives(dt * 1000, now);
    if (!this.running) return;
    this.moveRescues(dt * 1000, now);
    this.moveClaims(now);
    this.moveGrabs(now);
    if (!this.running) return;
    this.checkEdges(dt * 1000, now);
    this.checkStays(dt * 1000, now);
    this.checkWin(now);
  }

  private planPing(now: number) {
    const every = this.d.settings.pingEvery * 1000;
    while (this.d.nextPing <= now) this.d.nextPing += every;
  }

  /** When somebody else becomes the host, if this one does not come back. Until a planned game begins, everybody is away. */
  private get hostGoneAt(): number {
    const { hostId, settings, meetAt, hostBackBy } = this.d;
    const host = this.player(hostId);
    if (!host || host.online) return Infinity;
    return Math.max(host.offlineAt + (settings.patchy ? HOST_GRACE_PATCHY : HOST_GRACE), meetAt && meetAt + HOST_LATE, hostBackBy);
  }

  /**
   * Starts the clock again by moving the whole game so far forward by however long
   * it stood still. Every time stays right relative to every other, replay included.
   */
  private unpause(now: number) {
    const { d } = this;
    if (!d.pause) return;
    const by = now - d.pause.at;
    d.stops.push([d.pause.at, by]);
    d.pause = null;
    d.startedAt += by;
    d.hideUntil += by;
    d.endsAt += by;
    d.nextPing += by;
    d.nextDrop += by;
    d.nextSurprise += by;
    if (d.surprise) d.surprise = { ...d.surprise, until: d.surprise.until + by };
    if (d.swapAt) d.swapAt += by;
    if (d.drop) {
      d.drop.at += by;
      d.drop.until += by;
    }
    for (const o of d.objectives?.open ?? []) o.until += by;
    for (const c of d.claims) c.until += by;
    if (d.asking) d.asking.at += by;
    for (const w of d.plan?.windows ?? []) {
      w.reveal += by;
      w.start += by;
      w.end += by;
    }
    for (const p of d.players) {
      if (p.caughtAt !== null) p.caughtAt += by;
      if (p.outsideSince !== null) p.outsideSince += by;
      if (p.stay) p.stay.since += by;
      p.trackedAt += by;
      p.lockedUntil += by;
      p.safeUntil += by;
      p.claimAfter += by;
      if (p.it?.since) p.it = { ...p.it, since: p.it.since + by };
      if (p.grab) p.grab = { ...p.grab, at: p.grab.at + by };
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

  private tryLoot(p: Player, now: number) {
    const { d } = this;
    if (!d.drop || !p.fix || p.role === 'out' || d.phase !== 'active' || this.timeUp(now)) return;
    // Allow for poor GPS, but only a little: this is a race.
    if (distance(p.fix, d.drop) > DROP_RANGE + Math.min(15, p.fix.acc / 2)) return;
    const what = p.role === 'hunter' ? 'scan' : this.random() < 0.5 ? 'ghost' : 'decoy';
    const side = p.role === 'hunter' ? 'hunters' : 'runners';
    d.drop = null;
    p.powerups[what]++;
    const own = (q: Player) => q.role === p.role && this.mates(p, q);
    this.tell({ kind: 'looted', side, id: p.id, what }, own);
    this.tell({ kind: 'looted', side, id: null, what: null }, (q) => !own(q));
    this.note({ kind: 'looted', id: p.id, what }, now);
    this.dirty = true;
  }

  // ---- surprises ---------------------------------------------------------------

  /** Four or five a game, and nobody can tell when. */
  private untilSurprise() {
    return Math.round(Math.min(600, Math.max(60, this.d.settings.duration * 12)) * (700 + 600 * this.random()));
  }

  private moveSurprises(now: number) {
    const { d } = this;
    if (d.surprise && d.surprise.what !== 'fog' && now >= d.surprise.until) {
      d.surprise = null;
      this.dirty = true;
    }
    if (!d.settings.surprises || now < d.nextSurprise) return;
    d.nextSurprise = now + this.untilSurprise();
    // The last minute is exciting enough, and two at once are too much to follow.
    if (d.endsAt - now < 60_000 || d.surprise) return;
    const { compassOnly, questions, huntersLive } = d.settings;
    const can: Surprise[] = ['gift'];
    if (d.nextPing < d.endsAt) can.push('fog');
    // Where hunters get no spots at all, this would be the end of it.
    if (!compassOnly && !questions) can.push('lights');
    if (huntersLive) can.push('vanish');
    const other = can.filter((it) => it !== d.lastSurprise);
    const what = other[Math.floor(this.random() * other.length)] ?? 'gift';
    d.lastSurprise = what;
    if (what === 'gift') {
      for (const p of d.players) if (p.role !== 'out') p.powerups[p.role === 'hunter' ? 'scan' : this.random() < 0.5 ? 'ghost' : 'decoy']++;
    } else d.surprise = { what, until: what === 'fog' ? d.nextPing : now + SURPRISE_LASTS[what] };
    this.tell({ kind: 'surprise', what });
    this.note({ kind: 'surprise', what }, now);
    this.dirty = true;
  }

  /** Nobody learns anything from this ping. Whoever had a ghost or a decoy ready for it still has it. */
  private skipPing() {
    this.d.surprise = null;
    this.tell({ kind: 'fogged' });
    this.dirty = true;
  }

  // ---- objectives --------------------------------------------------------------

  private get goalLasts() {
    return Math.max(120_000, this.d.settings.duration * 15_000);
  }

  /**
   * Keeps a few on the map, far from each other and from `last`, and not under anyone's feet. In a small zone fewer are
   * open at a time: nobody can stand in two at once.
   */
  private openObjectives(now: number, last: LatLng[] = []) {
    const o = this.d.objectives;
    if (!o) return;
    const lasts = this.goalLasts;
    while (o.open.length < Math.min(OBJECTIVES_OPEN, o.total - o.taken)) {
      const others = [...o.open, ...last];
      const room = (at: LatLng) => Math.min(Infinity, ...others.map((q) => distance(at, q)));
      const tries = Array.from({ length: others.length ? 24 : 1 }, () => this.randomSpot(now));
      const spots = tries.filter((at) => o.open.every((q) => distance(at, q) >= 2 * OBJECTIVE_RANGE));
      if (!spots.length) break;
      const free = spots.filter((spot) => !this.runnersAt(spot, 2 * OBJECTIVE_RANGE, now).length);
      const at = (free.length ? free : spots).reduce((best, spot) => (room(spot) > room(best) ? spot : best));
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
    // Everyone knows the spot, so a name would say where they are.
    const friend = (q: Player) => q.role === 'runner' && this.mates(there[0], q);
    this.tell({ kind: 'taken', id: there[0].id, left }, friend);
    this.tell({ kind: 'taken', id: null, left }, (q) => !friend(q));
    this.note({ kind: 'taken', id: there[0].id, left }, now);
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
      const there = this.runnersAt(wait.spot, RESCUE_RANGE, now).filter((q) => now >= q.safeUntil && this.mates(p, q));
      const begun = !wait.held && there.length;
      const news = this.hold(wait, !!there.length, RESCUE_HOLD, ms);
      if (wait.held >= RESCUE_HOLD) {
        this.setFree(p, there, now);
        continue;
      }
      // Hunters must not learn that anything is happening here, so not even an empty update goes to them.
      const friend = (q: Player) => q.role === 'runner' && this.mates(p, q);
      if (news) for (const q of this.d.players) if (q === p || friend(q)) this.fresh.add(q.id);
      if (!begun || now - wait.toldAt < FREEING_EVERY) continue;
      wait.toldAt = now;
      this.tell({ kind: 'freeing', id: p.id, by: there[0].id }, friend);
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
    p.wait = p.caughtAt = p.caughtBy = p.caughtHow = p.caughtProof = p.thaw = null;
    p.heard = {};
    p.tag = this.freeTag();
    p.safeUntil = now + RESCUE_SAFE;
    const friend = (q: Player) => q.role === 'runner' && this.mates(p, q);
    this.tell({ kind: 'freed', id: p.id, by }, friend);
    this.tell({ kind: 'freed', id: p.id, by: null }, (q) => !friend(q));
    this.note({ kind: 'freed', id: p.id, by }, now);
    this.changed(now);
  }

  /** Where they were caught. The hunter was right there, so their phone will do if the runner's has gone quiet. */
  private whereCaught({ fix }: Player, by: Player | null, now: number): LatLng | null {
    if (!this.d.plan) return null;
    const quiet = !fix || now - fix.at > HOLD_FRESH;
    const at = quiet && by?.fix && by.fix.at > (fix?.at ?? 0) ? by.fix : fix;
    return at && this.beside(at);
  }

  /** Friends have to come here, so it is never somewhere off limits, but at the nearest way out. */
  private beside(p: LatLng): LatLng {
    const at = stepOut(this.d.plan!.base, p, CLEAR) ?? p;
    return { lat: round(at.lat), lng: round(at.lng) };
  }

  /** Catches that were undone, for the replay. */
  freed(): Freed[] {
    const { startedAt, freed } = this.d;
    return freed.map((f) => ({ ...f, at: f.at + startedAt, until: f.until + startedAt }));
  }

  /** What happened, for the replay and for whoever keeps it. */
  log(): LogEntry[] {
    return this.d.log.map((e) => ({ ...e, at: e.at + this.d.startedAt }));
  }

  /** When those who were not a runner from the start became one, for the replay. */
  late(): Record<string, number> {
    return Object.fromEntries(this.d.players.filter((p) => p.late !== undefined).map((p) => [p.id, this.d.startedAt + p.late!]));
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
      this.note({ kind: 'closing' }, now);
    }
  }

  private checkEdges(ms: number, now: number) {
    const { d } = this;
    const z = zoneStateAt(d.plan!, now);
    for (const p of this.having('runner')) {
      if (!p.fix) continue;
      if (d.settings.patchy && now - p.fix.at > EDGE_FRESH) {
        // They may be back in by now, with a phone that cannot say so.
        if (p.outsideSince === null || p.exposed) continue;
        p.outsideSince = Math.min(now, p.outsideSince + ms);
        this.unheard.add(p.id);
        continue;
      }
      // Their own phone counts as well, and should have the same time left.
      if (this.unheard.delete(p.id)) this.fresh.add(p.id);
      // Give imprecise GPS the benefit of the doubt.
      const { metres, off } = edgeAt(z, p.fix, now);
      const outside = metres < -Math.min(20, p.fix.acc / 2);
      const why = off ? { off } : {};
      if (!outside) {
        if (p.outsideSince === null) continue;
        p.outsideSince = null;
        p.exposed = false;
        this.tell({ kind: 'back' }, (q) => q.id === p.id);
        this.dirty = true;
      } else if (p.outsideSince === null) {
        p.outsideSince = now;
        this.tell({ kind: 'outside', ...why }, (q) => q.id === p.id);
        this.dirty = true;
      } else if (!p.exposed && now - p.outsideSince >= d.settings.grace * 1000) {
        if (d.settings.penalty === 'out') {
          this.takeOut(p, null, 'zone', now);
        } else {
          p.exposed = true;
          this.tell({ kind: 'exposed', id: p.id, ...why }, (q) => q.id === p.id || q.role !== 'runner');
          this.note({ kind: 'exposed', id: p.id, ...why }, now);
        }
        this.dirty = true;
      }
    }
  }

  /** In a game where runners have to keep moving. Pacing up and down in the same place is staying there. */
  private checkStays(ms: number, now: number) {
    const limit = this.d.settings.linger * 60_000;
    if (!limit) return;
    for (const p of this.having('runner')) {
      const { fix, stay } = p;
      if (!fix) continue;
      if (!stay || distance(stay, fix) > LINGER_RANGE) {
        if (p.lingers) this.tell({ kind: 'movedOn' }, (q) => q === p);
        if (stay?.told) this.dirty = true;
        p.lingers = false;
        p.stay = { lat: fix.lat, lng: fix.lng, since: now, told: false, quiet: false };
        continue;
      }
      // They may have moved on by now, with a phone that cannot say so.
      if (now - fix.at > HOLD_FRESH) {
        stay.since = Math.min(now, stay.since + ms);
        stay.quiet = true;
        continue;
      }
      // Their own phone counts as well, and should have the same time left.
      if (stay.quiet && stay.told) this.fresh.add(p.id);
      stay.quiet = false;
      const left = stay.since + limit - now;
      if (!stay.told && left <= Math.min(LINGER_WARNING, limit / 2)) {
        stay.told = true;
        this.tell({ kind: 'lingering' }, (q) => q === p);
        this.dirty = true;
      }
      if (p.lingers || left > 0) continue;
      p.lingers = true;
      this.tell({ kind: 'exposed', id: p.id, lingers: true }, (q) => q === p || q.role !== 'runner');
      this.note({ kind: 'exposed', id: p.id, lingers: true }, now);
      this.dirty = true;
    }
  }

  private ping(now: number) {
    const { d } = this;
    const unseen = new Set<string>();
    const decoys = new Set<string>();
    for (const p of d.players) {
      if (p.role === 'out') continue;
      const armed = p.role === 'runner' ? p.armed : null;
      p.armed = null;
      if (armed === 'ghost') {
        unseen.add(p.id);
        this.tell({ kind: 'ghosted', id: p.id }, (q) => q.role !== 'runner' || q.id === p.id);
        this.note({ kind: 'ghost', id: p.id }, now);
        continue;
      }
      if (p.role === 'runner') p.owed = d.settings.patchy && armed !== 'decoy' && (!p.fix || now - p.fix.at > HOLD_FRESH);
      const at = armed === 'decoy' ? p.decoyAt : p.fix;
      if (!at) {
        if (p.role === 'runner') unseen.add(p.id);
        continue;
      }
      // A decoy is rounded and aged like the real thing, or it would give itself away.
      const age = p.fix ? Math.round((now - p.fix.at) / 1000) : 0;
      p.pings = [{ lat: round(at.lat), lng: round(at.lng), at: now, age }, ...p.pings].slice(0, PING_HISTORY);
      if (armed !== 'decoy') continue;
      p.decoyAt = null;
      decoys.add(p.id);
      this.note({ kind: 'decoy', id: p.id }, now);
    }
    if (d.settings.compassOnly) for (const p of this.having('hunter')) p.lead = this.leadFor(p, now);
    if (d.settings.questions) {
      const seen = this.having('runner').filter((r) => r.pings[0]?.at === now);
      d.asking = {
        at: now, near: askRange(zoneStateAt(d.plan!, now), now), clues: [], decoys: [...decoys],
        spots: Object.fromEntries(seen.map((r) => [r.id, { lat: r.pings[0].lat, lng: r.pings[0].lng }])),
      };
    }
    this.tell({ kind: 'pinged' }, (q) => !unseen.has(q.id) && !decoys.has(q.id));
    this.tell({ kind: 'pinged', decoy: true }, (q) => decoys.has(q.id));
    this.dirty = true;
  }

  /** In a game on poor signal: having none at a ping only puts it off, or the best hiding place would be a dead spot. */
  private pingLate(p: Player, now: number) {
    p.owed = false;
    p.pings = [{ lat: round(p.fix!.lat), lng: round(p.fix!.lng), at: now, age: 0 }, ...p.pings].slice(0, PING_HISTORY);
    if (this.d.settings.compassOnly) {
      for (const h of this.having('hunter')) {
        const lead = this.leadFor(h, now);
        if (lead && (!h.lead || lead.metres < h.lead.metres)) h.lead = lead;
      }
    }
    const { asking } = this.d;
    if (asking) {
      // Until now it may have gone by where they were when there was some.
      this.unask(p.id);
      const spot = { lat: p.pings[0].lat, lng: p.pings[0].lng };
      asking.spots[p.id] = spot;
      for (const c of asking.clues) (isYes(c, spot) ? c.yes : c.no).push(p.id);
    }
    this.tell({ kind: 'found', id: p.id }, (q) => q === p || (this.side(q) !== 'runner' && this.insider(q)));
    this.dirty = true;
  }

  /** A hunter's question about where everyone was at the last ping. The spots themselves stay here. */
  private answer(p: Player, ask: Ask, now: number) {
    const { asking, plan, phase, settings } = this.d;
    if (!settings.questions || !ASKS.includes(ask) || phase !== 'active' || p.role !== 'hunter') return;
    if (!asking || !plan) throw new Refused('Wait for the first ping.');
    const mine = asking.clues.filter((c) => c.by === p.id);
    if (mine.some((c) => c.ask === ask)) throw new Refused('You have asked that already.');
    if (mine.length >= ASKS_EACH) throw new Refused('No questions left until the next ping.');
    if (!p.fix || (!p.bot && now - p.fix.at > LOST_AFTER)) throw new Refused('Your phone does not know where you are yet.');
    const me = { lat: round(p.fix.lat), lng: round(p.fix.lng) };
    const { c } = circleAt(zoneStateAt(plan, now), now);
    const middle = { lat: round(c.lat), lng: round(c.lng) };
    const metres = ask === 'middle' ? Math.round(distance(me, middle)) : asking.near;
    if (ask === 'middle' && metres < 10) throw new Refused('You are in the middle yourself.');
    const clue: Clue = { by: p.id, ask, at: ask === 'middle' ? middle : me, metres, yes: [], no: [] };
    for (const r of this.having('runner')) {
      const spot = asking.spots[r.id];
      if (!spot) continue;
      const yes = isYes(clue, spot);
      (yes ? clue.yes : clue.no).push(r.id);
      this.tell({ kind: 'asked', id: p.id, ask, metres, yes, ...(asking.decoys.includes(r.id) && { decoy: true }) }, (q) => q === r);
    }
    asking.clues.push(clue);
    this.tell({ kind: 'clue', clue }, (q) => this.tookPart(q) && this.side(q) !== 'runner');
    this.changed(now);
  }

  private askingFor(viewer: Player): Asking | null {
    const { asking, phase } = this.d;
    if (!asking || phase !== 'active' || !this.tookPart(viewer) || this.side(viewer) === 'runner') return null;
    const { at, near, clues } = asking;
    return { at, near, clues, left: viewer.role === 'hunter' ? ASKS_EACH - clues.filter((c) => c.by === viewer.id).length : 0 };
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

  private tryCatch(p: Player, tag: string | undefined, now: number, inTime: boolean) {
    const { d } = this;
    if (d.phase !== 'active' || p.role !== 'hunter') return;
    if (tag === undefined && d.settings.indoors) throw new Refused('Type the 4 digits on their screen.');
    if (tag === undefined) {
      const near = this.having('runner').filter(
        (q) => q.bot && q.fix && p.fix && distance(q.fix, p.fix) <= BOT_TAG_RANGE,
      );
      const bot = near.find((q) => now >= q.safeUntil) ?? near[0];
      if (!d.practice || !bot) throw new Refused('Nobody close enough. Keep moving.');
      return this.tagged(bot, p, 'near', now);
    }
    this.tagged(this.withCode(p, tag, this.having('runner'), 'No runner has that tag code.', now), p, 'code', now, inTime);
  }

  /** Whose code they typed. */
  private withCode(p: Player, tag: unknown, among: Player[], none: string, now: number): Player {
    if (now < p.lockedUntil) {
      throw new Refused(`Too many tries. Wait ${secondsTo(p.lockedUntil, now)}.`);
    }
    const q = among.find((r) => r.tag === tag);
    if (!q) {
      // Twice as long each time, or a hunter could sit and work through every number.
      if (++p.misses % TAG_TRIES === 0) p.lockedUntil = now + TAG_LOCK * 2 ** (p.misses / TAG_TRIES - 1);
      throw new Refused(none);
    }
    p.misses = 0;
    return q;
  }

  private tagged(q: Player, by: Player, proof: Proof, now: number, inTime = false) {
    if (this.timeUp(now) && !inTime && !this.claimOn(q)) throw new Refused('Time is up.');
    this.notSafe(q, now);
    this.takeOut(q, by, 'tag', now, proof);
  }

  private notSafe(q: Player, now: number) {
    if (now >= q.safeUntil) return;
    const why = rescueOn(this.d.settings) ? 'was only just set free' : 'is safe for a moment';
    throw new Refused(`${q.name} ${why}. Wait ${secondsTo(q.safeUntil, now)}.`);
  }

  // ---- sides that change hands ----------------------------------------------------

  /** To the other side, and all that belongs to it. Nobody is out. */
  private turn(p: Player, role: 'hunter' | 'runner', now: number, safe = 0) {
    const { d } = this;
    const powerups = p.spare ?? this.kit(role);
    const spare = p.powerups;
    this.toSidelines(p, role);
    p.powerups = powerups;
    p.spare = spare;
    p.startRole = role;
    p.caughtAt = p.caughtBy = p.caughtHow = p.caughtProof = null;
    if (role === 'runner') {
      p.tag = this.freeTag();
      p.safeUntil = safe && now + safe;
    } else {
      p.idle = now - d.startedAt;
      if (d.settings.play !== 'tag') p.hunted = true;
    }
    if (d.turns.length < LOG_KEPT) d.turns.push({ id: p.id, at: now - d.startedAt, role });
  }

  private sidesChanged(event: Turn, now: number) {
    this.tell(event);
    // A hunter could have read them, and may be a friend now.
    if (this.d.settings.indoors) for (const q of this.d.players) if (q.wait) q.tag = this.freeTag();
    this.note(event, now);
    this.restartSwap(now);
    this.clockIt(now);
    this.changed(now);
  }

  /** From now, or from the last catch. Not at all if it would only be for the last moments. */
  private restartSwap(now: number) {
    const { d } = this;
    const at = now + d.settings.swap * 60_000;
    d.swapAt = d.settings.swap && d.phase === 'active' && at <= d.endsAt - SWAP_LAST ? at : 0;
    this.dirty = true;
  }

  /** Nobody has been caught for so long that it is somebody else's turn. */
  private moveSwap(now: number) {
    const { d } = this;
    // Whoever is being asked whether they were caught gets to answer first.
    if (!this.running || !d.swapAt || now < d.swapAt || d.claims.length) return;
    if (d.settings.teams) return this.swapTeams(now);
    const fits = (p: Player) => p.id !== d.vip;
    const pick = (from: Player[]) => {
      const here = from.filter((p) => p.online);
      const all = here.length ? here : from;
      return all[Math.floor(this.random() * all.length)] as Player | undefined;
    };
    const hunters = this.having('hunter');
    const longest = Math.min(...hunters.map((p) => p.idle));
    const runner = pick(hunters.filter((p) => p.idle === longest));
    const hunter = pick(this.having('runner').filter(fits));
    if (!runner || !hunter) return this.restartSwap(now);
    this.turn(hunter, 'hunter', now);
    this.turn(runner, 'runner', now, SWAP_SAFE);
    this.quietStart(now);
    this.sidesChanged({ kind: 'swapped', hunter: hunter.id, runner: runner.id }, now);
  }

  /** Whoever runs now has to get away first, so the next ping takes as long as the first one did. */
  private quietStart(now: number) {
    this.d.nextPing = now + this.d.settings.pingEvery * 1000;
  }

  /** The next team hunts, those who were caught too, and the one that hunted runs. */
  private swapTeams(now: number) {
    const { d } = this;
    const was = d.hunting!;
    // Whoever the host took out stays out.
    const playing = (team: number) => this.members(team).filter((p) => p.role !== 'out' || (p.caughtAt !== null && p.caughtHow !== 'host'));
    const ready = this.teams.flatMap((_, i) => (i !== was && playing(i).some((p) => p.online) ? i : []));
    if (!ready.length) return this.restartSwap(now);
    const next = ready.reduce((best, i) => (d.teams[i].hunts < d.teams[best].hunts ? i : best));
    d.teams[was].hunts++;
    d.hunting = next;
    for (const p of playing(next)) this.turn(p, 'hunter', now);
    for (const p of this.members(was)) if (p.role === 'hunter') this.turn(p, 'runner', now, SWAP_SAFE);
    this.quietStart(now);
    this.sidesChanged({ kind: 'sides', team: next }, now);
  }

  /** In tag and sardines a catch takes nobody out. True if this was one of those. */
  private changesHands(p: Player, by: Player, now: number): boolean {
    const { play } = this.d.settings;
    if (play !== 'tag' && play !== 'sardines') return false;
    by.catches++;
    if (play === 'tag') {
      this.turn(p, 'hunter', now);
      this.turn(by, 'runner', now, TAG_SAFE);
      this.sidesChanged({ kind: 'it', id: p.id, by: by.id }, now);
      return true;
    }
    this.turn(by, 'runner', now);
    this.sidesChanged({ kind: 'spotted', id: by.id, by: p.id, left: this.having('hunter').length }, now);
    this.checkWin(now);
    return true;
  }

  /** When tag and sardines are over, and who is it when that person goes. True if there is nothing else to check. */
  private checkHands(at: number): boolean {
    const { d } = this;
    const { play } = d.settings;
    if (play !== 'tag' && play !== 'sardines') return false;
    const hunters = this.having('hunter');
    const runners = this.having('runner');
    // Somebody can leave while the clock stands still.
    const now = d.pause?.at ?? at;
    if (play === 'sardines') {
      if (!runners.length) this.end('hunters', at);
      else if (!hunters.length || this.lastOne) this.end('runners', at);
      return true;
    }
    if (hunters.length + runners.length < 2) {
      this.end('runners', at);
    } else if (!hunters.length) {
      const here = runners.filter((p) => p.online);
      const from = here.length ? here : runners;
      const next = from[Math.floor(this.random() * from.length)];
      this.turn(next, 'hunter', now);
      this.sidesChanged({ kind: 'it', id: next.id, by: null }, now);
    } else if (!runners.length) {
      // Everyone left is it, so whoever was that longest may run.
      const next = hunters.reduce((a, b) => (b.idle < a.idle ? b : a));
      this.turn(next, 'runner', now, TAG_SAFE);
      this.sidesChanged({ kind: 'it', id: hunters.find((p) => p !== next)!.id, by: null }, now);
    }
    return true;
  }

  /** In sardines: everyone else has found them. */
  private get lastOne(): boolean {
    return this.having('hunter').length === 1 && this.having('runner').some((p) => p.hunted);
  }

  /** Keeps count of how long everyone has been it. */
  private clockIt(at: number) {
    const now = this.d.pause?.at ?? at;
    for (const p of this.d.players) {
      if (!p.it) continue;
      const on = this.d.phase === 'active' && p.role === 'hunter';
      if (on === (p.it.since !== null)) continue;
      p.it = on ? { ...p.it, since: now } : { time: p.it.time + now - p.it.since!, since: null };
      this.dirty = true;
    }
  }

  /** Nobody wins tag or sardines as a side. */
  private champions(): string[] | null {
    const { play } = this.d.settings;
    if (play === 'tag') {
      // Being it for a short time because you came late is no feat.
      const all = this.d.players.filter((p) => p.it && p.role !== 'out' && !p.latecomer);
      const least = Math.min(...all.map((p) => p.it!.time));
      return all.filter((p) => p.it!.time === least).map((p) => p.id);
    }
    if (play !== 'sardines') return null;
    // Time ran out, so it was a good place. Otherwise everyone wins but the last one looking.
    return this.having('runner').filter((p) => this.lastOne || !p.hunted).map((p) => p.id);
  }

  /** Whether winning is worth points to them. Whoever found the others in sardines has theirs for that. */
  private prized(p: Player): boolean {
    return !!this.d.winners?.includes(p.id) && (this.d.settings.play === 'tag' || !this.lastOne);
  }

  /** For the replay. */
  turns() {
    return this.d.turns.map((t) => ({ ...t, at: t.at + this.d.startedAt }));
  }

  // ---- indoors ----------------------------------------------------------------------

  private advanceIndoors(ms: number, now: number) {
    this.moveSwap(now);
    if (now >= this.d.nextPing) {
      this.squeak(now);
      this.planPing(now);
    }
    this.moveThaws(ms, now);
    this.moveClaims(now);
    if (!this.running) return;
    this.checkWin(now);
    for (const p of this.d.players) {
      const warmth = this.warmthOf(p, now);
      if (warmth === p.warmth) continue;
      p.warmth = warmth;
      this.fresh.add(p.id);
    }
  }

  /** What a ping is where no phone knows its place: the phones of the free runners are heard, so that hunters can go by ear. */
  private squeak(now: number) {
    const quiet = new Set<string>();
    for (const p of this.having('runner')) {
      if (p.armed === 'ghost') {
        quiet.add(p.id);
        this.tell({ kind: 'ghosted', id: p.id }, (q) => q.role !== 'runner' || q === p);
        this.note({ kind: 'ghost', id: p.id }, now);
      }
      p.armed = null;
    }
    const loud = (q: Player) => q.role === 'runner' && !quiet.has(q.id);
    this.tell({ kind: 'squeak', loud: true }, loud);
    this.tell({ kind: 'squeak', loud: false }, (q) => !loud(q));
    this.dirty = true;
  }

  /** How well the nearest of the other side comes in, if the phones on both sides can tell. */
  private warmthOf(p: Player, now: number): Warmth | null {
    const other = p.role === 'hunter' ? 'runner' : p.role === 'runner' ? 'hunter' : null;
    if (!other || !p.witness) return null;
    const them = this.having(other).filter((q) => q.witness);
    if (!them.length) return null;
    const near = (dbm: number) => them.some((q) => (p.role === 'runner' ? this.heardBy(p, q, dbm, HEARD_FRESH, now) : this.heardBy(q, p, dbm, HEARD_FRESH, now)));
    return near(TOUCH_DBM) ? 'hot' : near(WARM_DBM) ? 'warm' : 'cold';
  }

  /** Whether this is a frozen friend of theirs. */
  private frozenFor(p: Player, q: Player): boolean {
    return !!q.wait && this.d.settings.indoors && this.mates(p, q);
  }

  /** A friend's phone right beside a frozen one for a while is as good as the code. */
  private moveThaws(ms: number, now: number) {
    for (const p of this.d.players) {
      if (!p.wait) continue;
      const beside = (q: Player | undefined) => !!q && q.role === 'runner' && now >= q.safeUntil && this.mates(p, q) && this.heardBy(q, p, TOUCH_DBM, GRAB_HEARD, now);
      const held = p.thaw && this.player(p.thaw.by);
      const by = beside(held || undefined) ? held! : this.having('runner').find(beside);
      if (!by) {
        if (p.thaw) this.fresh.add(p.id).add(p.thaw.by);
        p.thaw = null;
        continue;
      }
      if (by !== held) {
        if (held) this.fresh.add(held.id);
        p.thaw = { by: by.id, held: 0 };
      } else {
        p.thaw = { by: by.id, held: p.thaw!.held + ms };
      }
      this.fresh.add(p.id).add(by.id);
      if (p.thaw.held >= RESCUE_HOLD) this.setFree(p, [by], now);
    }
  }

  private thawFor(viewer: Player): { id: string; held: number } | null {
    const p = this.d.players.find((q) => q.thaw && (q === viewer || q.thaw.by === viewer.id));
    return p ? { id: p.id, held: share(p.thaw!.held, RESCUE_HOLD) } : null;
  }

  /** A friend types the code on a frozen phone. */
  private free(p: Player, tag: unknown, now: number) {
    const { d } = this;
    if (d.phase !== 'active' || !d.settings.indoors || !rescueOn(d.settings) || p.role !== 'runner') return;
    // Two friends could set each other free for ever.
    if (now < p.safeUntil) throw new Refused(`You were only just set free yourself. Wait ${secondsTo(p.safeUntil, now)}.`);
    const q = this.withCode(p, tag, d.players.filter((r) => this.frozenFor(p, r)), 'No frozen friend has that code.', now);
    this.setFree(q, [p], now);
  }

  /** Nobody's phone knows who was near indoors, so they say so themselves if it could be more than one. */
  private caughtByWhom(p: Player, by: unknown): Player | null {
    if (!this.d.settings.indoors) return this.nearestHunter(p, 150);
    const hunters = this.having('hunter');
    const one = hunters.length === 1 ? hunters[0] : hunters.find((h) => h.id === by);
    if (!one) throw new Refused('Say who caught you.');
    return one;
  }

  // ---- catching without a code ---------------------------------------------------

  /** What the phones know about how close a hunter is to a runner. */
  private closeness(runner: Player, hunter: Player, now: number): { how: 'touching' | 'near' | 'far' | 'unknown'; metres: number | null } {
    const a = runner.fix;
    const b = hunter.fix;
    const known = a && b && now - a.at <= HOLD_FRESH && now - b.at <= HOLD_FRESH;
    const metres = known ? distance(a, b) : null;
    const slack = known ? vague(a, b) : 0;
    const near = metres !== null && metres <= CLAIM_RANGE + slack;
    // Bluetooth does not reach that far, so then something is wrong with it.
    if (this.heardBy(runner, hunter, near ? NEAR_DBM : TOUCH_DBM, HEARD_FRESH, now) && !(metres !== null && metres > 100 + slack)) {
      return { how: 'touching', metres };
    }
    if (metres === null) return { how: 'unknown', metres };
    return { how: near ? 'near' : 'far', metres };
  }

  /** Whether a runner's phone has just heard a hunter's at least this well. */
  private heardBy(runner: Player, hunter: Player, dbm: number, within: number, now: number): boolean {
    const heard = runner.heard[hunter.id];
    return !!heard && now - heard.at <= within && heard.dbm >= dbm;
  }

  private claimOn(runner: Player) {
    return this.d.claims.find((c) => c.id === runner.id);
  }

  /**
   * A hunter names who they caught. Two phones side by side are proof. If the phones are only somewhere
   * near each other, that is not: the runner may be behind a hedge, so they are asked. Too far apart
   * is refused, and costs a wait, because otherwise naming people would be a way to find them.
   */
  private claim(p: Player, id: unknown, now: number) {
    const { d } = this;
    if (d.phase !== 'active' || p.role !== 'hunter') return;
    const q = this.having('runner').find((r) => r.id === id);
    if (!q) throw new Refused('They are not a runner any more.');
    if (d.claims.some((c) => c.by === p.id)) throw new Refused('Wait until the last one is settled.');
    if (now < p.claimAfter) throw new Refused(`Wait ${secondsTo(p.claimAfter, now)} before you name someone again. A code always works.`);
    this.notSafe(q, now);
    if (this.claimOn(q)) throw new Refused(`Another hunter says they caught ${q.name}. Wait a moment.`);
    const { how, metres } = this.closeness(q, p, now);
    if (how === 'far') {
      p.claimAfter = now + CLAIM_WAIT;
      throw new Refused(`Your phone is not close enough to ${q.name}’s. Type the code on their screen instead.`);
    }
    if (how === 'touching') return this.tagged(q, p, 'phones', now, true);
    if (q.bot) return this.tagged(q, p, 'near', now, true);
    d.claims.push({ by: p.id, id: q.id, judge: null, said: null, metres: metres === null ? null : Math.round(metres), until: now + askTime(d.settings.patchy) });
    this.tell({ kind: 'claimed', id: q.id, by: p.id }, (r) => r === q);
  }

  /** The runner did not agree. Somebody with nothing to gain decides, and if nobody can, it does not count. */
  private doubt(c: Claim, said: 'no' | 'nothing', now: number) {
    const judge = this.judgeFor(c);
    if (!judge) return this.settle(c, null, now);
    c.said = said;
    c.judge = judge.id;
    c.until = now + judgeTime(this.d.settings.patchy);
    this.tell({ kind: 'unsure', id: c.id, by: c.by, judge: judge.id }, (p) => [c.id, c.by, judge.id].includes(p.id));
    this.dirty = true;
  }

  private judgeFor(c: Claim): Player | null {
    const fair = (p: Player | undefined) => p && p.online && !p.bot && p.id !== c.by && p.id !== c.id;
    const host = this.player(this.d.hostId);
    const out = this.having('out');
    const referee = out.find((p) => this.referee(p) && fair(p));
    if (referee) return referee;
    // Someone waiting to be set free is still a runner.
    const can = [host, ...out.filter((p) => this.tookPart(p) && !p.wait)].filter((p) => fair(p)) as Player[];
    // Best of all is a team that neither of them is in.
    const theirs = this.d.settings.teams ? [c.by, c.id].map((id) => this.player(id)?.team) : [];
    return can.find((p) => !theirs.includes(p.team)) ?? can[0] ?? null;
  }

  /** Time is up, so there is nothing left to ring for or to run to, however long it takes to settle the rest. */
  private standStill() {
    const { d } = this;
    for (const p of d.players) {
      if (p.outsideSince === null && !p.stay) continue;
      p.outsideSince = p.stay = null;
      p.exposed = p.lingers = false;
      this.dirty = true;
    }
    if (!d.drop) return;
    d.drop = null;
    this.dirty = true;
  }

  /**
   * In a game on poor signal: whether a hunter without any may still have a catch to send from before time was up. Asked
   * only once it is. Where a catch would change nothing by then, nobody has to wait for one.
   */
  private awaitsWord(now: number): boolean {
    const { d } = this;
    if (!d.settings.patchy || d.objectives || d.settings.play === 'tag') return false;
    if (!d.overtime) {
      d.overtime = Object.fromEntries(this.having('hunter').filter((p) => this.gone(p, now)).map((p) => [p.id, d.endsAt + OVERTIME]));
      this.dirty = true;
    }
    for (const [id, until] of Object.entries(d.overtime)) {
      if (now < until && this.player(id)?.role === 'hunter') continue;
      delete d.overtime[id];
      this.dirty = true;
    }
    return Object.keys(d.overtime).length > 0;
  }

  /** Whether their phone has no signal just now, and not for so long that nothing it has kept is worth sending any more. */
  private gone(p: Player, now: number): boolean {
    if (p.bot) return false;
    if (!p.online) return now - p.offlineAt < LONGEST_WAIT * 1000;
    // A line can be dead for a while before anyone is told, but by then there is no word of where they are.
    return !this.d.settings.indoors && !!p.fix && now - p.fix.at > EDGE_FRESH;
  }

  private settle(c: Claim, proof: Proof | null, now: number) {
    const { d } = this;
    d.claims = d.claims.filter((q) => q !== c);
    this.dirty = true;
    const by = this.player(c.by);
    const q = this.player(c.id);
    if (by?.role !== 'hunter' || q?.role !== 'runner') return;
    if (proof) return this.takeOut(q, by, 'tag', now, proof);
    by.claimAfter = now + CLAIM_WAIT;
    this.tell({ kind: 'cleared', id: c.id, by: c.by }, (p) => p === by || p === q);
  }

  private moveClaims(now: number) {
    for (const c of [...this.d.claims]) {
      // Settling one can end the game, and settle others.
      if (!this.d.claims.includes(c)) continue;
      const by = this.player(c.by);
      const q = this.player(c.id);
      if (by?.role !== 'hunter' || q?.role !== 'runner') this.settle(c, null, now);
      else if (this.closeness(q, by, now).how === 'touching') this.settle(c, 'phones', now);
      else if (c.judge && !this.player(c.judge)?.online) this.doubt(c, c.said!, now);
      else if (now < c.until) continue;
      else if (c.judge) this.settle(c, null, now);
      else this.doubt(c, 'nothing', now);
    }
  }

  /** In a game with automatic catches, staying right next to a runner is enough. The runner is warned, and can still get away. */
  private moveGrabs(now: number) {
    if (!this.d.settings.autoCatch) return;
    for (const p of this.having('runner')) {
      const held = p.grab && this.player(p.grab.by);
      const beside = (h: Player | null | undefined) => !!h && h.role === 'hunter' && now >= p.safeUntil && this.rightBeside(p, h, h === held, now);
      if (beside(held)) {
        if (now < p.grab!.at) continue;
        this.takeOut(p, held!, 'tag', now, this.closeness(p, held!, now).how === 'touching' ? 'phones' : 'near');
        if (!this.running) return;
        continue;
      }
      const by = this.having('hunter').find((h) => h !== held && beside(h));
      if (!by && !p.grab) continue;
      p.grab = by ? { by: by.id, at: now + GRAB_HOLD } : null;
      if (by) this.tell({ kind: 'grabbed', by: by.id }, (q) => q === p);
      this.fresh.add(p.id);
    }
  }

  /** Vague GPS never catches anyone by itself, and good GPS lets them go again whatever was heard. */
  private rightBeside(p: Player, h: Player, already: boolean, now: number): boolean {
    const { metres } = this.closeness(p, h, now);
    const sure = metres !== null && Math.max(p.fix!.acc, h.fix!.acc) <= GRAB_VAGUE;
    if (sure && metres <= (already ? GRAB_FREE : GRAB_RANGE)) return true;
    if (sure && metres > GRAB_FREE + vague(p.fix!, h.fix!)) return false;
    return this.heardBy(p, h, TOUCH_DBM, GRAB_HEARD, now);
  }

  /** What a runner's phone heard over Bluetooth. The strongest of the last few seconds counts, because bodies get in the way. */
  private hear(p: Player, heard: unknown, now: number) {
    if (this.d.phase !== 'active' || this.d.pause || p.role !== 'runner' || !Array.isArray(heard)) return;
    const senders = this.d.players.filter((q) => q.role === 'hunter' || this.frozenFor(p, q));
    for (const one of heard.slice(0, MAX_PLAYERS)) {
      if (!Array.isArray(one)) continue;
      const [beacon, dbm] = one;
      if (typeof beacon !== 'string' || typeof dbm !== 'number' || !(dbm < 20 && dbm > -128)) continue;
      const h = senders.find((q) => q.beacon === beacon.toLowerCase());
      if (!h) continue;
      const was = p.heard[h.id];
      if (!was || dbm >= Math.min(was.dbm, TOUCH_DBM) || now - was.at > HEARD_FRESH) p.heard[h.id] = { dbm, at: now };
    }
    // Nobody should have to wait for the next tick to know.
    this.moveClaims(now);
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

  private takeOut(p: Player, by: Player | null, how: CatchHow, now: number, proof: Proof | null = null, to: Role = infectionOn(this.d.settings) ? 'hunter' : 'out') {
    if (how === 'tag') {
      if (by) by.idle = this.counted(now) - this.d.startedAt;
      this.restartSwap(now);
      if (by && this.changesHands(p, by, now)) return;
    }
    // A pause is no time at all, so leaving during one counts from when it began.
    p.caughtAt = this.d.pause?.at ?? this.counted(now);
    p.caughtBy = by?.id ?? null;
    p.caughtHow = how;
    p.caughtProof = proof;
    if (by) by.catches++;
    const { powerups } = p;
    this.toSidelines(p, to);
    // Only a catch can be undone. Leaving, the zone and the host are for good.
    const wiped = !!this.d.settings.teams && !this.having('runner').some((q) => this.mates(p, q));
    // Leaving is no catch, so then it is someone else's turn.
    const vip = p.id === this.d.vip;
    const lost = vip && (how === 'tag' || how === 'zone');
    if (how === 'tag' && rescueOn(this.d.settings) && !wiped && !lost) {
      p.wait = { spot: this.whereCaught(p, by, now), held: 0, toldAt: 0 };
      p.powerups = powerups;
      // For the friend who comes to free them.
      if (this.d.settings.indoors) p.tag = this.freeTag();
    }
    if (to === 'hunter') p.idle = this.counted(now) - this.d.startedAt;
    const which = this.d.vip && (how === 'tag' || how === 'zone') ? { vip } : {};
    this.tell({ kind: 'caught', id: p.id, by: p.caughtBy, how, waiting: !!p.wait, proof, ...which });
    // Leaving and changing sides are written down where they happen, because hunters do that too.
    if (how === 'tag' || how === 'zone') this.note({ kind: 'caught', id: p.id, by: p.caughtBy, how, proof }, now);
    if (wiped) {
      // Nobody is left who could set the others free.
      for (const q of this.members(p.team)) if (q.wait) Object.assign(q, { wait: null, thaw: null, tag: '' });
      if (this.having('runner').length) {
        this.tell({ kind: 'wiped', team: p.team });
        this.note({ kind: 'wiped', team: p.team }, now);
      }
    }
    if (vip && !lost) {
      const next = (this.d.vip = this.pickVip());
      if (next) {
        this.note({ kind: 'vip', id: next }, now);
        this.tell({ kind: 'vip', id: next }, (q) => this.side(q) === 'runner' || this.referee(q));
      }
    }
    if (lost) this.end('hunters', now);
    else this.checkWin(now);
    this.changed(now);
  }

  private toSidelines(p: Player, role: Role) {
    p.role = role;
    p.tag = '';
    p.mark = null;
    p.armed = null;
    p.decoyAt = null;
    p.pings = [];
    p.outsideSince = p.stay = null;
    p.exposed = p.lingers = false;
    p.powerups = { ghost: 0, decoy: 0, scan: 0 };
    p.lead = null;
    this.unask(p.id);
    p.target = null;
    p.wait = null;
    p.safeUntil = 0;
    p.heard = {};
    p.grab = null;
    p.thaw = null;
    p.owed = false;
    p.claimAfter = 0;
    this.d.claims = this.d.claims.filter((c) => c.by !== p.id && c.id !== p.id);
  }

  /** Nobody looks for them any more, or what was true of them then is not now. */
  private unask(id: string) {
    const { asking } = this.d;
    if (!asking) return;
    delete asking.spots[id];
    asking.clues = asking.clues.map((c) => ({ ...c, yes: c.yes.filter((r) => r !== id), no: c.no.filter((r) => r !== id) }));
  }

  /** Host override: fixes mistakes and places late arrivals. */
  private assign(p: Player, role: Role, now: number) {
    const forGood = p.wait && role === 'out';
    if (p.role === role && !forGood) return;
    this.note({ kind: 'side', id: p.id, role }, now);
    // Nobody is caught for good in these, so the host cannot do that to them either.
    if (['tag', 'sardines'].includes(this.d.settings.play) && p.role !== 'out' && role !== 'out') {
      this.turn(p, role, this.d.pause?.at ?? now);
      this.clockIt(now);
      return this.checkWin(now);
    }
    if (p.role === 'runner' || forGood) {
      this.takeOut(p, null, 'host', now, null, role);
      return this.follow(p);
    }
    const neverPlayed = p.startRole === 'out';
    this.toSidelines(p, role);
    if (role === 'runner' && p.startRole !== 'runner') p.late = (this.d.pause?.at ?? now) - this.d.startedAt;
    if (neverPlayed) {
      p.startRole = role;
      p.latecomer = true;
      if (this.d.settings.play === 'tag') p.it ??= { time: 0, since: null };
    }
    if (role === 'hunter') p.idle = now - this.d.startedAt;
    // Late arrivals have none yet.
    if (this.d.beacons) p.beacon ||= this.newBeacon(p);
    if (role === 'runner') {
      const by = p.caughtBy && this.player(p.caughtBy);
      if (by) by.catches = Math.max(0, by.catches - 1);
      p.caughtAt = p.caughtBy = p.caughtHow = p.caughtProof = null;
      p.tag = this.freeTag();
      if (p.startRole === 'hunter') p.startRole = 'runner';
    }
    this.follow(p);
    this.checkWin(now);
  }

  /** A whole team hunts, and the others run. So changing sides is changing teams. */
  private follow(p: Player) {
    const { hunting, settings } = this.d;
    if (!settings.teams || hunting === null || p.role === 'out' || (p.role === 'hunter') === (p.team === hunting)) return;
    p.team = p.role === 'hunter' ? hunting : this.smallest(this.teams.flatMap((_, i) => (i === hunting ? [] : i)));
  }

  private checkWin(now: number) {
    if (!this.running || this.checkHands(now)) return;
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
    d.claims = [];
    d.overtime = null;
    d.swapAt = 0;
    d.surprise = null;
    this.clockIt(now);
    d.winners = this.champions();
    const earned = new Map<Player, number>();
    // Getting away takes every objective, also when the host ends it early or the hunters go home.
    const left = !!d.objectives && d.objectives.taken < d.objectives.total;
    for (const p of d.players) {
      p.exposed = p.lingers = false;
      p.outsideSince = p.stay = null;
      if (p.wait) p.tag = '';
      p.wait = null;
      p.safeUntil = 0;
      p.grab = null;
      p.heard = {};
      p.thaw = p.warmth = null;
      const away = d.winners ? this.prized(p) : winner === 'runners' && p.startRole === 'runner' && p.caughtAt === null && !left;
      const prize = winner === 'hunters' && !!d.vip && this.player(d.vip)?.caughtBy === p.id;
      // Whoever is it most tags most, and that is not what tag is about.
      const catches = d.settings.play === 'tag' ? 0 : p.catches;
      earned.set(p, catches * POINTS.catch + p.took * POINTS.objective + p.rescues * POINTS.rescue + (away ? POINTS.away : 0) + (prize ? POINTS.vip : 0));
      p.points += earned.get(p)!;
      p.earned = earned.get(p)!;
    }
    this.scoreTeams(earned);
    this.tell({ kind: 'ended', winner });
    // The host left when only latecomers were still here, and from now on one of those will do.
    if (this.player(d.hostId)?.left) this.passHost(d.hostId);
    this.changed(now);
  }

  // ---- movement --------------------------------------------------------------

  private locate(p: Player, m: { lat: number; lng: number; acc: number }, now: number) {
    // A phone that sends it all the same is not listened to.
    if (this.d.settings.indoors) return;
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
      p.wait.spot = this.beside(m);
      this.dirty = true;
      return;
    }
    if (this.d.pause) return;
    this.record(p, now);
    if (p.owed && p.role === 'runner' && this.d.phase === 'active' && !this.timeUp(now)) this.pingLate(p, now);
  }

  private record(p: Player, now: number) {
    const fix = p.fix!;
    this.tryLoot(p, now);
    this.walk(p, fix, fix.acc);
    if (now - p.trackedAt >= 5000) {
      p.trackedAt = now;
      this.tracks.push([p.id, now - this.d.startedAt, round(fix.lat), round(fix.lng)]);
    }
  }

  private walk(p: Player, { lat, lng }: LatLng, acc: number) {
    p.anchor ??= { lat, lng };
    const moved = distance(p.anchor, { lat, lng });
    if (moved <= Math.max(8, Math.min(40, acc))) return;
    p.distance += moved;
    p.anchor = { lat, lng };
  }

  /**
   * Adds where a phone was while it had no signal, and says how many of its steps were of any use. This is for looking back:
   * nobody is caught, seen or let off by it. Only in a game on poor signal does standing at a spot count afterwards too.
   * The clock may have been stopped meanwhile, and the phone never knew.
   */
  fillIn(id: string, steps: unknown, now: number): number {
    const { d } = this;
    const p = this.player(id);
    if (!p || d.settings.indoors || !Array.isArray(steps) || !this.tookPart(p) || (!this.running && d.phase !== 'ended')) return 0;
    const sent = this.filled.get(id) ?? 0;
    if (sent >= FILL_LIMIT) return 0;
    this.filled.set(id, sent + Math.max(FILL_LEAST, steps.length));
    const end = (d.phase === 'ended' ? d.endedAt : d.pause?.at ?? now) - d.startedAt;
    const last = p.role === 'out' && p.caughtAt !== null ? Math.min(end, p.caughtAt - d.startedAt) : end;
    let used = 0;
    const walked: Track = [];
    for (const step of steps.slice(0, TRAIL_PART)) {
      if (!Array.isArray(step) || !step.every(Number.isFinite)) continue;
      const [when, lat, lng] = step as [number, number, number];
      if (!(Math.abs(lat) <= 85 && Math.abs(lng) <= 180)) continue;
      if (d.stops.some(([at, by]) => when >= at && when < at + by)) continue;
      const at = this.played(when);
      if (at < 0 || at > last) continue;
      this.tracks.push([id, at, round(lat), round(lng)]);
      walked.push([d.startedAt + at, lat, lng]);
      used++;
      // Anything older has been counted already.
      if (d.startedAt + at <= p.trackedAt) continue;
      p.trackedAt = d.startedAt + at;
      this.walk(p, { lat, lng }, 0);
    }
    if (d.settings.patchy) this.countStays(p, walked, now);
    return used;
  }

  /** What a runner did without signal counts once it is known: an objective they stood at, or a friend they set free. */
  private countStays(p: Player, walked: Track, now: number) {
    const { d } = this;
    const may = () => d.phase === 'active' && !d.pause && !this.timeUp(now) && p.role === 'runner';
    for (const spot of [...(d.objectives?.open ?? [])]) {
      if (may() && longestStay(walked, spot, OBJECTIVE_RANGE, spot.until - this.goalLasts) >= OBJECTIVE_HOLD) this.take(spot, [p], now);
    }
    for (const q of d.players) {
      if (!may() || !q.wait?.spot || !this.mates(p, q)) continue;
      if (longestStay(walked, q.wait.spot, RESCUE_RANGE, Math.max(q.caughtAt!, p.safeUntil)) >= RESCUE_HOLD) this.setFree(q, [p], now);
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
    this.seat();
  }

  private randomSpot(now: number): LatLng {
    const { plan } = this.d;
    // Aim for ground that will survive the next shrink.
    const { base, to: k } = zoneStateAt(plan!, now);
    for (let i = 0; i < 30; i++) {
      const at = offset(k.c, Math.sqrt(this.random()) * k.r * 0.9, this.random() * 360);
      if (inPlay(base, at, CLEAR)) return at;
    }
    if (!base.off) return k.c;
    // Most of it is off limits, so go and look. The last circle always has room.
    const { at, room } = roomiest(base, k);
    return room >= CLEAR ? at : roomiest(base, plan!.circles.at(-1)!).at;
  }

  /** The next stretch of a bot's walk there. They keep out of what is off limits, and wait beside it for anyone who does not. */
  private wayTo(from: LatLng, target: LatLng, now: number): LatLng | null {
    const z = zoneStateAt(this.d.plan!, now);
    if (!z.base.off) return target;
    if (offDistance(z.base, from) < 0) return stepOut(z.base, from, CLEAR);
    const to = stepOut(z.base, target, CLEAR);
    return to && wayRound(z.base, from, to, (at) => insideZone(z, at, now));
  }

  private moveBots(dt: number, now: number) {
    const hunters = this.having('hunter').filter((p) => p.fix);
    const open = this.d.objectives?.open ?? [];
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
        } else if ([...open, ...this.waitingSpots(b)].some((spot) => distance(spot, b.fix!) < 10)) {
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
        if (this.random() < 0.1 * dt) this.botAsks(b, now);
        if (seen.length) {
          const prey = seen.sort((x, y) => near(x.fix!) - near(y.fix!))[0];
          b.target = prey.fix;
          if (near(prey.fix!) < 7) {
            this.takeOut(prey, b, 'tag', now, 'near');
            if (!this.running) return;
            b.target = null;
            continue;
          }
        } else if (!b.target || b.lead) {
          const fresh = this.having('runner')
            .map((r) => r.pings[0])
            .filter((g) => g && now - g.at < this.d.settings.pingEvery * 1000)
            .sort((x, y) => near(x) - near(y));
          const heard = this.d.settings.questions ? this.guess(now)
            : this.d.settings.compassOnly ? b.lead && offset(b.fix, b.lead.metres, b.lead.bearing) : fresh[0];
          b.target = heard && near(heard) > 15 ? heard : this.randomSpot(now);
          // A direction is only good from where it was given.
          b.lead = null;
        }
      }

      if (!b.target || distance(b.fix, b.target) < 4) b.target = null;
      const target = b.target ?? (b.target = this.lure(b) ?? this.randomSpot(now));
      const next = this.wayTo(b.fix, target, now);
      // Nowhere they can walk to, or as near as they can get, so think of somewhere else.
      if (!next || distance(b.fix, next) < 0.5) b.target = null;
      const step = next ? Math.min(speed * dt, distance(b.fix, next)) : 0;
      b.fix = { ...offset(b.fix, step, next ? bearing(b.fix, next) : 0), acc: 5, at: now };
      this.moved = true;
      this.record(b, now);
    }
  }

  private botAsks(b: Player, now: number) {
    const mine = this.d.asking?.clues.filter((c) => c.by === b.id);
    if (!mine || mine.length >= ASKS_EACH) return;
    const open = ASKS.filter((ask) => ask !== 'middle' && !mine.some((c) => c.ask === ask));
    this.answer(b, open[Math.floor(this.random() * open.length)], now);
    // To think again.
    b.target = null;
  }

  /** Somewhere a runner could have been, going by the answers so far. */
  private guess(now: number): LatLng | null {
    const { clues = [] } = this.d.asking ?? {};
    const known = this.having('runner').filter((r) => clues.some((c) => c.yes.includes(r.id) || c.no.includes(r.id)));
    for (let i = 0; i < 20 && known.length; i++) {
      const spot = this.randomSpot(now);
      if (known.some((r) => mayBe(clues, r.id, spot))) return spot;
    }
    return null;
  }

  /** Something on the map worth a bot's while, now and then. */
  private lure(b: Player): LatLng | null {
    const { drop, objectives } = this.d;
    if (drop && this.random() < 0.3) return { lat: drop.lat, lng: drop.lng };
    // Hunters keep an eye on the people they caught, unless they only have a compass.
    const waiting = b.role === 'runner' || !this.d.settings.compassOnly ? this.waitingSpots(b) : [];
    if (waiting.length && this.random() < (b.role === 'runner' ? 0.6 : 0.2)) return waiting[Math.floor(this.random() * waiting.length)];
    if (!objectives?.open.length || this.random() < (b.role === 'runner' ? 0.3 : 0.7)) return null;
    const { lat, lng } = objectives.open[Math.floor(this.random() * objectives.open.length)];
    return { lat, lng };
  }

  /** A runner can only help their own team. */
  private waitingSpots(b: Player): LatLng[] {
    return this.d.players.flatMap((p) => (b.role === 'hunter' || this.mates(b, p) ? (p.wait?.spot ?? []) : []));
  }

  // ---- what each player may see ------------------------------------------------

  private needsHelp(p: Player): boolean {
    return !!this.d.pause?.help.includes(p.id);
  }

  tookPart(p: Player): boolean {
    return p.startRole !== 'out';
  }

  private referee(p: Player): boolean {
    return isReferee(p, this.d.phase);
  }

  /** Anyone else only has the code, and learns nothing about where people are, or were. */
  insider(p: Player): boolean {
    return this.tookPart(p) || this.referee(p);
  }

  /**
   * The one place that decides who sees whom live. Hunters never get a runner here
   * unless that runner stayed outside the zone past the grace period or in one place for too long, or asked for help, or
   * the lights are on for everyone.
   * Nor does a caught one, even while waiting to be set free: a hunter may be looking at their phone.
   */
  private canSeeLive(viewer: Player, target: Player): boolean {
    if (!this.running || !this.insider(viewer) || viewer.id === target.id) return false;
    if (this.needsHelp(target)) return true;
    if (target.role === 'out') return false;
    if (this.referee(viewer)) return true;
    const going = this.d.surprise?.what;
    if (target.role === 'hunter') return this.side(viewer) !== 'runner' || (this.d.settings.huntersLive && going !== 'vanish');
    if (viewer.role === 'runner') return this.d.settings.runnersTogether && this.mates(viewer, target);
    return (target.exposed || target.lingers || going === 'lights') && !viewer.wait;
  }

  private canSeePings(viewer: Player, target: Player): boolean {
    if (!this.running || !this.tookPart(viewer) || viewer.id === target.id || !target.pings.length) return false;
    if (target.role === 'runner') return this.side(viewer) !== 'runner' && !this.d.settings.compassOnly && !this.d.settings.questions;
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
    const runner = viewer.role === 'runner' || this.referee(viewer);
    if (!o || (this.d.phase === 'hiding' && !runner)) return null;
    const open = o.open.map(({ held, ...spot }) => ({ ...spot, held: runner ? share(held, OBJECTIVE_HOLD) : 0 }));
    return { total: o.total, taken: o.taken, open };
  }

  /** Hunters caught them there, so they know the spots, but never that anyone has come to help. */
  private waitingFor(viewer: Player): Waiting[] {
    const referee = this.referee(viewer);
    if (!this.insider(viewer) || (!referee && this.side(viewer) !== 'runner' && this.d.settings.compassOnly)) return [];
    return this.d.players.flatMap((p) => {
      if (!p.wait?.spot || (this.side(viewer) === 'runner' && !this.mates(viewer, p))) return [];
      const told = viewer.role === 'runner' || viewer === p || referee;
      return [{ id: p.id, ...p.wait.spot, held: told ? share(p.wait.held, RESCUE_HOLD) : 0 }];
    });
  }

  private claimsFor(viewer: Player): Claim[] {
    return this.d.claims.filter((c) => [c.by, c.id, c.judge].includes(viewer.id))
      .map((c) => (c.judge === viewer.id ? c : { ...c, metres: null }));
  }

  private floorFor(viewer: Player): Floor {
    const { speakers, asking } = this.d.floor;
    const here = (id: string) => !!this.player(id);
    return {
      speakers: speakers.filter(here),
      asking: asking.filter((id) => here(id) && (viewer.id === this.d.hostId || viewer.id === id)),
    };
  }

  /** The one after the next circle. Never more, so that nobody can plan for the last one. */
  private zoneAhead(now: number): ZoneState | null {
    const { plan, pause } = this.d;
    if (!plan || !this.running) return null;
    const next = plan.windows[zoneStateAt(plan, pause?.at ?? now).stage];
    return next ? zoneStateAt(plan, next.reveal) : null;
  }

  viewFor(viewer: Player, now: number): StateMsg {
    const { d } = this;
    const pings: StateMsg['pings'] = {};
    const marks: StateMsg['marks'] = {};
    for (const p of d.players) if (this.canSeePings(viewer, p)) pings[p.id] = p.pings;
    const side = this.side(viewer);
    if (this.running && side !== 'out') {
      for (const p of d.players) if (p.mark && this.together(p, viewer)) marks[p.id] = p.mark;
    }
    return {
      t: 'state',
      now,
      game: {
        code: d.code,
        phase: d.phase,
        practice: d.practice,
        settings: d.settings,
        // The host may still go back outside, and then it is there again.
        zone: d.settings.indoors ? null : d.zone,
        live: d.plan && zoneStateAt(d.plan, d.phase === 'ended' ? d.endedAt : (d.pause?.at ?? now)),
        ...(d.settings.patchy && { ahead: this.zoneAhead(now) }),
        hostId: d.hostId,
        startedAt: d.startedAt,
        hideUntil: d.hideUntil,
        endsAt: d.endsAt,
        endedAt: d.endedAt,
        nextPing: d.nextPing,
        drop: d.drop,
        surprise: d.surprise,
        objectives: this.objectivesFor(viewer),
        asking: this.askingFor(viewer),
        waiting: this.waitingFor(viewer),
        floor: this.floorFor(viewer),
        winner: d.winner,
        winners: d.winners,
        swapAt: d.swapAt,
        vip: d.phase === 'ended' || (this.running && (this.side(viewer) === 'runner' || this.referee(viewer))) ? d.vip : null,
        pause: d.pause,
        claims: this.claimsFor(viewer),
        ...(d.overtime && { awaits: Object.keys(d.overtime) }),
        houseRules: d.houseRules,
        meetAt: d.meetAt,
        savedBy: d.players.filter((p) => this.savedFor(p)).length,
        rounds: d.rounds,
        teams: d.settings.teams ? { list: this.teams, hunting: d.hunting ?? this.nextToHunt(), next: this.nextToHunt() } : null,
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
        lingers: viewer.stay?.told ? { lat: viewer.stay.lat, lng: viewer.stay.lng, until: viewer.stay.since + d.settings.linger * 60_000 } : null,
        lead: viewer.role === 'hunter' && d.settings.compassOnly ? viewer.lead : null,
        safeUntil: viewer.safeUntil > (d.pause?.at ?? now) ? viewer.safeUntil : null,
        grab: viewer.grab,
        // From the head start on, because a phone that is in a pocket by the time it matters may not hear of it.
        beacon: this.running && (viewer.role === 'hunter' || (viewer.wait && d.settings.indoors)) ? viewer.beacon || null : null,
        listen: this.running && viewer.role === 'runner' ? d.players.flatMap((h) => ((h.role !== 'hunter' && !this.frozenFor(viewer, h)) || h.bot || !h.beacon ? [] : h.beacon)) : [],
        warmth: this.running ? viewer.warmth : null,
        thaw: this.thawFor(viewer),
        saved: this.savedFor(viewer),
        reminded: !!viewer.push,
        ...(d.hostId === viewer.id && this.alike()),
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
        exposed: p.exposed || p.lingers,
        ...(p.lingers && !p.exposed && { lingers: true }),
        catches: p.catches,
        distance: d.phase === 'ended' ? Math.round(p.distance) : 0,
        waiting: !!p.wait,
        caughtAt: p.caughtAt,
        caughtBy: p.caughtBy,
        caughtHow: p.caughtHow,
        caughtProof: p.caughtProof,
        points: p.points,
        witness: p.witness,
        team: d.settings.teams && !this.referee(p) ? p.team : null,
        stops: !this.running && !!p.stops,
        archiveConsent: p.archiveConsent !== false,
        ...(p.noise && { noise: p.noise }),
        ...(!this.running && p.mute && { mute: true }),
        ...(this.absent(p, now) && { absent: true }),
        ...(p.it ? { it: p.it } : {}),
        battery: !this.running || p.id === viewer.id || this.together(p, viewer) || this.referee(viewer) ? p.battery ?? null : null,
      })),
      pings,
      marks,
      live: this.liveFor(viewer),
    };
  }

  /** When everything about this game should be erased. */
  expiresAt(): number {
    const { d } = this;
    return d.phase === 'ended' ? d.endedAt + KEEP_RESULTS : Math.max(d.touchedAt, d.meetAt) + KEEP_IDLE;
  }

  /** The next time `advance` must run even if nobody sends anything. An empty game has only its end to wait for. */
  nextWake(now: number, empty: boolean): number {
    const { pause, endsAt, meetAt, reminded, players } = this.d;
    if (this.running) return empty ? Math.max(now + 1000, pause ? pause.at + PAUSE_LIMIT : endsAt) : now + 30_000;
    const waiting = players.some((p) => p.online && !p.bot);
    const remind = this.d.phase === 'lobby' && meetAt !== reminded && players.some((p) => p.push) ? meetAt - SOON : Infinity;
    return Math.max(now + 1000, Math.min(remind, this.expiresAt(), waiting ? this.hostGoneAt : Infinity));
  }
}

/** How long somebody stayed within a few metres of a spot, by the steps their phone wrote down, in milliseconds. */
function longestStay(steps: Track, spot: LatLng, range: number, from: number): number {
  let best = 0, began = 0, last = -Infinity;
  for (const [at, lat, lng] of [...steps].sort((a, b) => a[0] - b[0])) {
    if (at < from || distance({ lat, lng }, spot) > range + STEP_VAGUE) {
      last = -Infinity;
      continue;
    }
    if (at - last > STEP_BREAK) began = at;
    best = Math.max(best, at - began);
    last = at;
  }
  return best;
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
const share = (held: number, full: number) => Math.round((held / full) * 100) / 100;
const secondsTo = (at: number, now: number) => {
  const s = Math.ceil((at - now) / 1000);
  return s === 1 ? '1 second' : `${s} seconds`;
};

const cleanName = (name: unknown): string => tidyName(name, NAME_LENGTH) || 'Player';

/** Empty if there is nothing in it that anyone could see. */
export function tidyName(name: unknown, length: number): string {
  const s = typeof name === 'string' ? name : '';
  // The odd ones out are letters that draw nothing, so they make names nobody can see. The joiners in a Persian name or
  // in a family of emoji draw nothing either, but without them it falls apart.
  const clean = s.replace(
    /((?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{M}\p{Script=Arabic}])[\u200C\u200D](?=[\p{Extended_Pictographic}\p{L}]))|[\p{C}\s\u115F\u1160\u2800\u3164\uFFA0]+/gu,
    (_, joiner?: string) => joiner ?? ' ',
  ).trim();
  return cut(clean, length);
}

/** Never through the middle of what people see as one character. */
function cut(name: string, length: number): string {
  let out = '';
  for (const { segment } of new Intl.Segmenter().segment(name)) {
    if ([...out, ...segment].length > length) break;
    out += segment;
  }
  // One character made of more than that is somebody being clever.
  return (out || [...name].slice(0, length).join('')).trim();
}

/** How far off the distance between two phones can be, in metres. */
const vague = (a: { acc: number }, b: { acc: number }) => Math.min(40, a.acc + b.acc);

export function randomId(n: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(bytes, (b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
}

/** Joiners stay, as emoji and some languages are built with them. */
function cleanLine(text: unknown, length = LINE_LENGTH): string {
  const s = typeof text === 'string' ? text : '';
  const clean = s.replace(/(?:(?![\u200C\u200D])[\p{C}\s])+/gu, ' ').trim();
  return /[^\p{C}\s]/u.test(clean) ? [...clean].slice(0, length).join('').trim() : '';
}
