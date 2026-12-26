import type { LatLng } from './geo';
import type { Settings } from './settings';
import type { Zone, ZonePlan, ZoneState } from './zone';

export type Phase = 'lobby' | 'hiding' | 'active' | 'ended';
export type Role = 'hunter' | 'runner' | 'out';
export type Pin = 'auto' | 'hunter' | 'runner';
export type Gps = 'none' | 'ok' | 'denied';
export type Side = 'hunters' | 'runners';

/** A frozen position handed to the other side. */
export interface Ping extends LatLng {
  at: number;
  /** Seconds old the fix already was when it was sent. */
  age: number;
}

export interface PublicPlayer {
  id: string;
  name: string;
  role: Role;
  startRole: Role;
  pin: Pin;
  online: boolean;
  gps: Gps;
  bot: boolean;
  /** Location has gone quiet mid-game. */
  lost: boolean;
  /** Outside the zone too long, so visible live. */
  exposed: boolean;
  catches: number;
  distance: number;
  caughtAt: number | null;
  caughtBy: string | null;
  caughtHow: CatchHow | null;
  /** Across every round of this game so far. */
  points: number;
}

/** What a round is worth. */
export const POINTS = { away: 3, catch: 1 };

export type CatchHow = 'tag' | 'zone' | 'left' | 'host';

export interface You {
  id: string;
  role: Role;
  host: boolean;
  /** Shown to a hunter when caught. Empty unless you are a runner. */
  tag: string;
  powerups: { ghost: number; decoy: number; scan: number };
  armed: 'ghost' | 'decoy' | null;
  lastPing: Ping | null;
  outsideSince: number | null;
}

/** A spot someone has pointed out to their own side. */
export interface Mark extends LatLng {
  at: number;
  until: number;
}

/** A crate both sides can race for. */
export interface Drop extends LatLng {
  /** When it landed, and when it goes again. */
  at: number;
  until: number;
}

/** The clock is stopped. Everyone who played can see the people who need help. */
export interface Pause {
  at: number;
  by: string;
  help: string[];
}

export type PowerUp = 'ghost' | 'decoy' | 'scan';

/** Quick calls to your own side, for people who are out of breath. */
export const SAYINGS = {
  runner: { near: 'Hunter near me', clear: 'All clear here', help: 'I need a distraction', split: 'Split up' },
  hunter: { seen: 'I can see one', going: 'I am going after them', cut: 'Cut them off', spread: 'Spread out' },
} as const;
export type Saying = keyof typeof SAYINGS.runner | keyof typeof SAYINGS.hunter;

export interface GameView {
  code: string;
  phase: Phase;
  practice: boolean;
  settings: Settings;
  zone: Zone | null;
  live: ZoneState | null;
  hostId: string;
  startedAt: number;
  hideUntil: number;
  endsAt: number;
  endedAt: number;
  nextPing: number;
  drop: Drop | null;
  winner: Side | null;
  pause: Pause | null;
  /** Rounds finished with this code. */
  rounds: number;
}

export interface StateMsg {
  t: 'state';
  now: number;
  game: GameView;
  you: You;
  players: PublicPlayer[];
  /** Newest first, per player. Only what this viewer is allowed to know. */
  pings: Record<string, Ping[]>;
  /** By the player who made them, for this viewer's own side only. */
  marks: Record<string, Mark>;
  live: LivePositions;
}

/** id -> [lat, lng, accuracy] */
export type LivePositions = Record<string, [number, number, number]>;

export type GameEvent =
  | { kind: 'joined' | 'left' | 'late' | 'host' | 'ghosted' | 'exposed'; id: string }
  | { kind: 'started' | 'released' | 'pinged' | 'closing' | 'outside' | 'back' }
  | { kind: 'zone'; stage: number }
  | { kind: 'paused'; id: string; help: boolean }
  | { kind: 'resumed' }
  | { kind: 'ok'; id: string }
  | { kind: 'scan'; id: string }
  | { kind: 'dropped' }
  /** The other side learns that it went, but not who has it or what was inside. */
  | { kind: 'looted'; side: Side; id: string | null; what: PowerUp | null }
  | { kind: 'said'; id: string; what: Saying }
  | { kind: 'marked'; id: string }
  | { kind: 'caught'; id: string; by: string | null; how: CatchHow }
  | { kind: 'ended'; winner: Side };

/** [time, lat, lng] */
export type Track = [number, number, number][];

/** Sent only once the game is over, when there is nothing left to hide. */
export interface Replay {
  tracks: Record<string, Track>;
  plan: ZonePlan;
}

export type ServerMsg =
  | StateMsg
  | { t: 'welcome'; id: string; token: string }
  | { t: 'pos'; now: number; live: LivePositions }
  | { t: 'event'; e: GameEvent }
  | { t: 'error'; msg: string }
  | { t: 'replay'; replay: Replay }
  | { t: 'bye'; why: 'gone' | 'kicked' | 'full' | 'replaced' };

export type ClientMsg =
  | { t: 'join'; name: string; hostKey?: string }
  | { t: 'resume'; token: string }
  | { t: 'leave' }
  | { t: 'name'; name: string }
  | { t: 'gps'; gps: Gps }
  | { t: 'loc'; lat: number; lng: number; acc: number }
  | { t: 'settings'; patch: Partial<Settings> }
  | { t: 'zone'; zone: Zone }
  | { t: 'pin'; id: string; pin: Pin }
  | { t: 'role'; id: string; role: Role }
  | { t: 'kick'; id: string }
  | { t: 'bots'; n: number }
  | { t: 'start' }
  | { t: 'end' }
  | { t: 'again' }
  | { t: 'pause'; help?: boolean }
  | { t: 'ok' }
  | { t: 'carryOn' }
  | { t: 'catch'; tag?: string }
  | { t: 'caught' }
  | { t: 'ghost' }
  | { t: 'decoy'; at: LatLng }
  | { t: 'scan' }
  | { t: 'say'; what: Saying }
  | { t: 'mark'; at: LatLng | null }
  | { t: 'replay' };

export interface Place extends LatLng {
  name: string;
  where: string;
  /** Rough size in metres, where the map knows it. */
  radius: number | null;
}

/** No vowels, so no words; no look-alikes, so codes survive being shouted across a park. */
export const CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
export const CODE_LENGTH = 5;
/** Also accepts a whole pasted join link. */
export const cleanCode = (s: string) =>
  s.slice(s.lastIndexOf('/') + 1).toUpperCase().replace(/[^A-Z]/g, '').slice(0, CODE_LENGTH);
export const isCode = (s: string) =>
  s.length === CODE_LENGTH && [...s].every((c) => CODE_ALPHABET.includes(c));

export const MAX_PLAYERS = 50;
export const NAME_LENGTH = 16;
/** How close you must be to tag a bot in practice, in metres. */
export const BOT_TAG_RANGE = 25;
/** How close you must be to pick up a supply drop, in metres. */
export const DROP_RANGE = 20;
