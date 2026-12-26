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
  /** Caught, but a free runner can still set them free. Their role is `out` until then. */
  waiting: boolean;
  /** Empty again once they are set free. */
  caughtAt: number | null;
  caughtBy: string | null;
  caughtHow: CatchHow | null;
  /** Across every round of this game so far. */
  points: number;
}

/** What a round is worth. An objective or a rescue counts for every runner who was there for it. */
export const POINTS = { away: 3, catch: 1, objective: 1, rescue: 1 };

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
  /** Hunters in a compass-only game: the way to the nearest runner, as of the last ping. */
  lead: Lead | null;
  /** Just set free, so nobody can catch you until this time, and you cannot set anyone free. */
  safeUntil: number | null;
}

/** Worked out by the server from where the hunter stood, so no phone is ever told the spot. */
export interface Lead {
  bearing: number;
  /** Rounded, because an exact distance and direction would be a spot on the map. */
  metres: number;
  at: number;
}

/** A spot the runners have to take, by standing on it for a while. */
export interface Objective extends LatLng {
  id: number;
  /** When it moves somewhere else if nobody has taken it, in case it is somewhere people cannot go. */
  until: number;
  /** 0 to 1, for runners only. Hunters always see 0. */
  held: number;
}

export interface Objectives {
  total: number;
  taken: number;
  /** The ones to go for now. A few at once, so that hunters cannot simply wait at one. */
  open: Objective[];
}

/** Where a caught runner waits to be set free. */
export interface Waiting extends LatLng {
  /** The player who is waiting. */
  id: string;
  /** 0 to 1, for free runners, and for the one who is waiting. Everyone else always sees 0. */
  held: number;
}

/** `team` is everyone on your own side just now. `all` is everyone in the game. */
export type Channel = 'team' | 'all';

/** Who may speak to everyone. The host always can. */
export interface Floor {
  speakers: string[];
  /** Only the host is told who else is asking. Anyone else sees at most themselves here. */
  asking: string[];
}

export interface Line {
  id: number;
  from: string;
  /** Kept with the line, because people can leave. */
  name: string;
  to: Channel;
  text: string;
  at: number;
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
  /** Null unless the game has them. Hunters are told once they are released. */
  objectives: Objectives | null;
  /** Empty for hunters in a compass-only game, who get no spots. `PublicPlayer.waiting` is always right. */
  waiting: Waiting[];
  floor: Floor;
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
  /** The other side learns that one went, but not who took it. */
  | { kind: 'taken'; id: string | null; left: number }
  /** To the host: someone would like to talk to everyone. */
  | { kind: 'asks'; id: string }
  /** To the person who asked, or who had it taken back. */
  | { kind: 'floor'; ok: boolean }
  /** `waiting` is whether they can still be set free. */
  | { kind: 'caught'; id: string; by: string | null; how: CatchHow; waiting: boolean }
  /** Someone has started to set this player free. For free runners, and for the player, who is not told who. */
  | { kind: 'freeing'; id: string; by: string | null }
  /** For everyone, but only free runners and the player are told who did it. */
  | { kind: 'freed'; id: string; by: string | null }
  | { kind: 'ended'; winner: Side };

/** [time, lat, lng] */
export type Track = [number, number, number][];

/** From being caught, by whom, until being set free. */
export interface Freed {
  id: string;
  by: string | null;
  at: number;
  until: number;
}

/** Sent only once the game is over, when there is nothing left to hide. */
export interface Replay {
  tracks: Record<string, Track>;
  /** Every catch that was undone, because `caughtAt` only has the one that lasted. */
  freed: Freed[];
  plan: ZonePlan;
}

export type ServerMsg =
  | StateMsg
  | { t: 'welcome'; id: string; token: string }
  | { t: 'pos'; now: number; live: LivePositions }
  | { t: 'event'; e: GameEvent }
  | { t: 'error'; msg: string }
  | { t: 'replay'; replay: Replay }
  /** Sent whole when you connect, and one at a time after that. Only lines that were meant for you. */
  | { t: 'lines'; lines: Line[] }
  /** Someone has started or stopped talking to you. Their sound follows as binary messages: see `Voice`. */
  | { t: 'talk'; id: string; n: number; to: Channel; on: boolean }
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
  | { t: 'text'; to: Channel; text: string }
  | { t: 'talk'; to: Channel; on: boolean }
  /** Asks to be allowed to talk to everyone, or takes it back. */
  | { t: 'ask'; on: boolean }
  /** The host lets someone talk to everyone, turns them down, or takes it back. */
  | { t: 'grant'; id: string; ok: boolean }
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
/** How close a runner must stay to an objective, in metres, and for how long. */
export const OBJECTIVE_RANGE = 25;
export const OBJECTIVE_HOLD = 15_000;
export const OBJECTIVES_OPEN = 3;

/** How close a free runner must stay to a caught one, in metres, and for how long. */
export const RESCUE_RANGE = 15;
export const RESCUE_HOLD = 10_000;
/** How long nobody can catch them again, so that a hunter cannot simply wait there. They cannot free anyone else either. */
export const RESCUE_SAFE = 20_000;

export const LINE_LENGTH = 140;
/** How many lines the server keeps for people who come back. */
export const LINES_KEPT = 100;

/**
 * Sound goes through the server live and is never stored. It is 16 kHz mono, packed as 4-bit IMA ADPCM,
 * because every phone can make and play that the same way, with no codec to disagree about.
 *
 * To the server, a binary message is one frame. From the server, it is one byte `n` from the
 * talker's `talk` message, and then the frame. A frame is:
 *   int16 LE  first sample
 *   uint8     step index
 *   uint8     unused, 0
 *   bytes     one 4-bit code for each sample after the first, low half first
 */
export const VOICE = {
  rate: 16_000,
  /** Samples in a frame: 160 ms. */
  frame: 2560,
  /** Bytes in the biggest frame the server passes on. */
  maxBytes: 1400,
  /** A stuck button must not fill the air for ever. */
  longest: 60_000,
} as const;
