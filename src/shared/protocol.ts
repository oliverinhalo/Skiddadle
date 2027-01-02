import type { LatLng } from './geo';
import type { Ask, Asking, Clue } from './questions';
import type { Settings } from './settings';
import type { Team } from './teams';
import type { Zone, ZonePlan, ZoneState } from './zone';

export type Phase = 'lobby' | 'hiding' | 'active' | 'ended';
export type Role = 'hunter' | 'runner' | 'out';
export type Pin = 'auto' | 'hunter' | 'runner' | 'referee';
export type Gps = 'none' | 'ok' | 'denied';
export type Side = 'hunters' | 'runners';

/** What someone with the code can know about a game before they join it. */
export interface GameInfo {
  phase: Phase;
  practice: boolean;
  /** Played in a house, where nobody needs a map. */
  indoors: boolean;
  /** The host's name. */
  host: string;
  players: number;
  full: boolean;
  /** Milliseconds since it began, if it has. */
  ago: number;
  /** When it is, in a game that was planned for later. Otherwise 0. */
  meetAt: number;
}

/** How far ahead a game can be planned, in milliseconds. */
export const PLAN_AHEAD = 31 * 24 * 3600_000;
/** From this long before a planned game, its lobby is one like any other, and whoever asked for it is reminded. */
export const SOON = 30 * 60_000;

/** Where a browser can be reached when the page is closed, as the browser itself gives it out. */
export interface PushTo {
  endpoint: string;
  p256dh: string;
  auth: string;
}
/** What it is then told: the game has another time, can begin at any moment, begins soon, or has begun. */
export type Note = { code: string; host: string } & ({ kind: 'meet' | 'soon'; at: number } | { kind: 'now' | 'began' });

/** A frozen position handed to the other side. */
export interface Ping extends LatLng {
  at: number;
  /** Seconds old the fix already was when it was sent. */
  age: number;
}

/** What a phone sounds like in its hiding place indoors. The first is everybody's until they pick another. */
export const NOISES = ['squeak', 'quack', 'meow', 'cuckoo', 'ring', 'robot'] as const;
export type Noise = (typeof NOISES)[number];
/** Milliseconds. Long enough for any of them, and to look up who is next. */
export const TRY_EVERY = 2600;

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
  /** That is because they stayed in one place, and not outside the zone. */
  lingers?: true;
  catches: number;
  distance: number;
  /** Caught, but a free runner can still set them free. Their role is `out` until then. */
  waiting: boolean;
  /** Empty again once they are set free. */
  caughtAt: number | null;
  caughtBy: string | null;
  caughtHow: CatchHow | null;
  /** What settled it, so that nobody has to argue about it afterwards. */
  caughtProof: Proof | null;
  /** Across every round of this game so far. */
  points: number;
  /** Their phone listens for hunters over Bluetooth, or lets itself be heard. See `You.listen`. */
  witness: boolean;
  /** Which of `GameView.teams` they are in, if there are any. */
  team: number | null;
  /** How much is left in their phone, once that is little. During a game only their own side is told. */
  battery: number | null;
  /** Their phone may not run this in the background, so the game stops for them once it is put away. Said before and after a game. */
  stops: boolean;
  /** Nobody would hear this phone, as far as it can tell. Said before and after a game. */
  mute?: true;
  /** Said they would come to a game that was planned, and has not been seen for a while. It starts without them. */
  absent?: true;
  /** All non-bot players have agreed to save this game's full replay to their accounts. */
  archiveConsent?: boolean;
  /** Only in tag: how long they have been it in milliseconds, and since when they are it now. */
  it?: { time: number; since: number | null };
  /** Only if they picked one, so that the others can hear who it is. */
  noise?: Noise;
}

/** Minutes. A shorter round is saved, but is not on the leaderboard, or a host could win one after the other by ending them. */
export const COUNTS_FROM = 2;

/** Which rounds the leaderboard adds up: those of this month, all of them, or those that somebody was in too. */
export const BOARDS = ['ever', 'month', 'together'] as const;
export type Board = (typeof BOARDS)[number];
export interface BoardRow {
  place: number;
  name: string;
  /** Whether this is whoever asked. */
  you: boolean;
  games: number;
  wins: number;
  score: number;
  catches: number;
  distance: number;
}

/** Percent. A phone with more than this gets through a game. */
export const LOW_BATTERY = 20;

/** Someone who looks after the game without playing it, and so may see all of it. Until the host gives them a side. */
export const isReferee = (p: Pick<PublicPlayer, 'pin' | 'startRole'>, phase: Phase) => p.pin === 'referee' && (phase === 'lobby' || p.startRole === 'out');

/** Whether they won, with their side or on their own. */
export const wonBy = (game: Pick<GameView, 'winner' | 'winners'>, p: Pick<PublicPlayer, 'id' | 'startRole'>) =>
  game.winners ? game.winners.includes(p.id) : game.winner === (p.startRole === 'hunter' ? 'hunters' : 'runners');

/** What a round is worth. An objective or a rescue counts for every runner who was there for it. */
export const POINTS = { away: 3, catch: 1, objective: 1, rescue: 1, vip: 2 };
/** For the team that was caught last, when nobody got away and there was more than one to catch. */
export const LAST_TEAM = 2;

export type CatchHow = 'tag' | 'zone' | 'left' | 'host';

/**
 * What settled a catch: the runner's code or word, two phones side by side over Bluetooth, staying
 * close in a game with automatic catches, or whoever was asked to decide.
 */
export type Proof = 'code' | 'yes' | 'phones' | 'near' | 'judge';

/** A hunter says they caught someone, and nothing has settled it yet. Only the people in it are told. */
export interface Claim {
  /** The hunter. */
  by: string;
  /** The runner. */
  id: string;
  /** Who decides, once the runner has said no or nothing. Until then, null. */
  judge: string | null;
  said: 'no' | 'nothing' | null;
  /** How far apart their phones were, for the judge only. Null if nobody knows. */
  metres: number | null;
  /** When the runner, or the judge, runs out of time. */
  until: number;
}

/** How strongly the nearest phone of the other side comes in over Bluetooth, which knows no direction. */
export type Warmth = 'cold' | 'warm' | 'hot';

export interface You {
  id: string;
  role: Role;
  host: boolean;
  /** Shown to a hunter when caught, and to a friend when frozen in freeze tag. Empty for everyone else. */
  tag: string;
  powerups: { ghost: number; decoy: number; scan: number };
  armed: 'ghost' | 'decoy' | null;
  lastPing: Ping | null;
  outsideSince: number | null;
  /** Runners who have to keep moving: the place they have been in for too long, and when hunters see them live. Null while there is time. */
  lingers: (LatLng & { until: number }) | null;
  /** Hunters in a compass-only game: the way to the nearest runner, as of the last ping. */
  lead: Lead | null;
  /** Just set free, so nobody can catch you until this time, and you cannot set anyone free. */
  safeUntil: number | null;
  /** Runners in a game with automatic catches: who is right next to you, and when that catches you. */
  grab: { by: string; at: number } | null;
  /**
   * Bluetooth, in the apps. A hunter's phone sends this service UUID out, and a runner's phone listens
   * for all the ones in `listen` and reports them with `heard`. Only hunters send, so nobody can find a
   * runner this way, and only the runner's own phone can say that a hunter was there, so no hunter can
   * make it up. All of them are the same up to the last 8 digits. In freeze tag whoever is frozen sends
   * too, for the friend who comes to free them: everyone can see where they are anyway.
   */
  beacon: string | null;
  listen: string[];
  /** Indoors only. Null if the phones on both sides cannot tell. */
  warmth: Warmth | null;
  /** Once it is over: this round is in your account. */
  saved: boolean;
  /** You hear about a planned game when the page is closed. */
  reminded: boolean;
  /** For the host: these asked for a name that somebody has whose phone is gone, and may be the same person. */
  alike?: { id: string; was: string }[];
  /** In freeze tag: a friend's phone is right beside a frozen one. From 0 to 1, for those two and nobody else. */
  thaw: { id: string; held: number } | null;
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

/** `team` is everyone on your own side just now, and in a game with teams only your own of those. `all` is everyone in the game. */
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
  /** When it was written, or when they began to say it. */
  at: number;
  /** Milliseconds it waited for signal before it got here. To whoever reads it, it is news all the same. */
  late?: number;
  /** Only if it was said out loud: whether these are all the words, or more may still come. */
  said?: 'part' | 'whole';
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
  /** In a game on poor signal, the zone after this one, for a phone that has no signal by the time it comes. */
  ahead?: ZoneState | null;
  hostId: string;
  startedAt: number;
  hideUntil: number;
  endsAt: number;
  endedAt: number;
  nextPing: number;
  drop: Drop | null;
  /** What is going on for everyone just now, in a game with surprises. */
  surprise: { what: Surprise; until: number } | null;
  /** Null unless the game has them. Hunters are told once they are released. */
  objectives: Objectives | null;
  /** For the hunters in a game with questions, from the first ping on. */
  asking: Asking | null;
  /** Empty for hunters in a compass-only game, who get no spots. `PublicPlayer.waiting` is always right. */
  waiting: Waiting[];
  floor: Floor;
  winner: Side | null;
  /** Once tag or sardines is over, where nobody wins as a side. */
  winners: string[] | null;
  /** When sides change if nobody is caught before that. 0 is never. */
  swapAt: number;
  /** For the runners, and for everyone afterwards. Null for the rest, and in a game without one. */
  vip: string | null;
  pause: Pause | null;
  claims: Claim[];
  /** Once time is up in a game on poor signal: the hunters without any, who may have caught somebody before that. The end waits for them. */
  awaits?: string[];
  /** What people agreed on before the game, in the host's words. Empty if nobody wrote it down. */
  houseRules: string;
  /** Before a game that was planned for later: when it is. Otherwise 0. */
  meetAt: number;
  /** Once it is over: how many players have it in their account, with everyone's route who did not opt out. */
  savedBy: number;
  /** Rounds finished with this code. */
  rounds: number;
  /** Null unless the host made teams. `hunting` hunts in this round, or the one about to start, and `next` in the one after this. */
  teams: { list: Team[]; hunting: number; next: number } | null;
}

/**
 * What can happen to everyone at once. `lights`: hunters see every runner live. `vanish`: runners do not see the hunters.
 * `fog`: the next ping finds nobody. `gift`: one more power-up each.
 */
export const SURPRISES = ['lights', 'vanish', 'fog', 'gift'] as const;
export type Surprise = (typeof SURPRISES)[number];
/** In milliseconds. Fog stays until the next ping, and a gift is there at once. */
export const SURPRISE_LASTS = { lights: 20_000, vanish: 60_000 };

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
  | { kind: 'joined' | 'late' | 'host' | 'ghosted'; id: string }
  /** With their name, because whoever leaves a lobby is no longer in the list of players. */
  | { kind: 'left'; id: string; name: string }
  | { kind: 'started' | 'released' | 'closing' | 'back' }
  /** To everyone else in the lobby: the host wrote them, or changed them. */
  | { kind: 'houseRules' }
  /** To everyone else in the lobby: when the game is now, or 0 if it can begin at any time again. */
  | { kind: 'meet'; at: number }
  /** To somebody who made an account after the round: it is in there now. */
  | { kind: 'saved' }
  /** `decoy` only to the runner who sent one, and nothing to a runner whose spot did not go out. */
  | { kind: 'pinged'; decoy?: true }
  /** This runner had no signal at the last ping, and is on the map now that they do. For the hunters and the runner. */
  | { kind: 'found'; id: string }
  /** `off` is whether they are somewhere that is off limits, and not outside the zone itself. */
  | { kind: 'outside'; off?: true }
  | { kind: 'exposed'; id: string; off?: true; lingers?: true }
  /** Only to that runner: they have to move on soon, and then that hunters no longer see them live. */
  | { kind: 'lingering' | 'movedOn' }
  | { kind: 'zone'; stage: number }
  | { kind: 'paused'; id: string; help: boolean }
  | { kind: 'resumed' }
  | { kind: 'longer'; id: string }
  | { kind: 'ok'; id: string }
  | { kind: 'scan'; id: string }
  /** To the hunters: somebody asked, and this is the answer. */
  | { kind: 'clue'; clue: Clue }
  /** To a runner: this hunter asked, and got this answer about them, or about their decoy. */
  | { kind: 'asked'; id: string; ask: Ask; metres: number; yes: boolean; decoy?: true }
  | { kind: 'dropped' }
  | { kind: 'surprise'; what: Surprise }
  /** It was time for a ping, and there was fog. */
  | { kind: 'fogged' }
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
  /** `waiting` is whether they can still be set free, and `vip` whether that was the VIP, in a game with one. */
  | { kind: 'caught'; id: string; by: string | null; how: CatchHow; waiting: boolean; proof: Proof | null; vip?: boolean }
  /** To the runners: the VIP has gone, so this is the new one. */
  | { kind: 'vip'; id: string }
  /** To the runner: this hunter says they caught you. */
  | { kind: 'claimed'; id: string; by: string }
  /** To the hunter, the runner and the judge: the runner did not agree, so somebody else decides. */
  | { kind: 'unsure'; id: string; by: string; judge: string }
  /** To the hunter and the runner: it does not count. */
  | { kind: 'cleared'; id: string; by: string }
  /** To the runner: stay this close to them and you are caught. */
  | { kind: 'grabbed'; by: string }
  /** Someone has started to set this player free. For free runners, and for the player, who is not told who. */
  | { kind: 'freeing'; id: string; by: string | null }
  /** For everyone, but only free runners and the player are told who did it. */
  | { kind: 'freed'; id: string; by: string | null }
  /** A team has nobody left, and others have. */
  | { kind: 'wiped'; team: number }
  | Turn
  /** Indoors: every free runner's phone is heard now, unless it is not `loud`. */
  | { kind: 'squeak'; loud: boolean }
  /** Before a game indoors: these phones are heard one after the other, `TRY_EVERY` apart. */
  | { kind: 'try'; order: string[] }
  | { kind: 'ended'; winner: Side };

/** Sides changed hands. */
export type Turn =
  /** Tag: `by` caught `id`, who is it from now on. Without `by`, the one who was it has gone. */
  | { kind: 'it'; id: string; by: string | null }
  /** Sardines: `id` found `by`, and hides with them now. So many are still looking. */
  | { kind: 'spotted'; id: string; by: string; left: number }
  /** Nobody was caught for too long, so these two changed places. */
  | { kind: 'swapped'; hunter: string; runner: string }
  /** The same with teams: this one hunts from now on. */
  | { kind: 'sides'; team: number };

/** The most steps in one message. */
export const TRAIL_PART = 200;
/** [time, lat, lng] */
export type Track = [number, number, number][];

/** From being caught, by whom, until being set free. */
export interface Freed {
  id: string;
  by: string | null;
  at: number;
  until: number;
}

/** Something that happened in a round, for looking back on. When it began and how it ended is in the game itself. */
export type Happening =
  | { kind: 'released' | 'closing' | 'resumed' }
  | { kind: 'caught'; id: string; by: string | null; how: CatchHow; proof: Proof | null }
  | { kind: 'freed'; id: string; by: string }
  /** An objective, and how many were still to go. */
  | { kind: 'taken'; id: string; left: number }
  /** The host gave someone a side in the middle of the round, or took them out. */
  | { kind: 'side'; id: string; role: Role }
  | { kind: 'left' | 'scan' | 'ghost' | 'decoy' | 'longer'; id: string }
  /** Who the VIP was, from the start or after the one before had gone. */
  | { kind: 'vip'; id: string }
  /** Nothing was heard from their phone for a while, and then it was back. */
  | { kind: 'quiet' | 'heard'; id: string }
  | { kind: 'exposed'; id: string; off?: true; lingers?: true }
  | { kind: 'looted'; id: string; what: PowerUp }
  | { kind: 'surprise'; what: Surprise }
  | { kind: 'paused'; id: string; help: boolean }
  | { kind: 'wiped'; team: number }
  | Turn;
/** `at` is server time. */
export type LogEntry = Happening & { at: number };

/** Sent only once the game is over, when there is nothing left to hide. */
export interface Replay {
  tracks: Record<string, Track>;
  /** Every catch that was undone, because `caughtAt` only has the one that lasted. */
  freed: Freed[];
  /** When anyone who was not a runner from the start became one. */
  late?: Record<string, number>;
  /** What happened, oldest first. */
  log?: LogEntry[];
  /** Everyone who went to the other side without being caught, oldest first. */
  turns?: { id: string; at: number; role: Role }[];
  /** Null for a game indoors, which has no tracks either. */
  plan: ZonePlan | null;
}

/** Why a game does not start, in words that the host's phone knows, so that it can offer a way on. */
export const NEEDS_PASS = 'This game needs a hosting pass before it can start.';

export type ServerMsg =
  | StateMsg
  /** `got` is the last of the numbered messages from this player that got through. See `Sent`. */
  | { t: 'welcome'; id: string; token: string; got?: number }
  | { t: 'got'; n: number }
  | { t: 'pos'; now: number; live: LivePositions }
  | { t: 'event'; e: GameEvent }
  | { t: 'error'; msg: string }
  | { t: 'replay'; replay: Replay }
  /** One path in the replay, which has more to it now that a phone is back. */
  | { t: 'route'; id: string; track: Track }
  /** The steps a phone took without signal have arrived, up to this one. */
  | { t: 'kept'; until: number }
  /** Sent whole when you connect, and one at a time after that. Only lines that were meant for you. */
  | { t: 'lines'; lines: Line[] }
  /** The same for what people say. A line grows while they talk, so one that you have already takes the place of the old one. */
  | { t: 'said'; lines: Line[] }
  /** Someone has started or stopped talking to you. Their sound follows as binary messages: see `Voice`. */
  | { t: 'talk'; id: string; n: number; to: Channel; on: boolean }
  | { t: 'bye'; why: 'gone' | 'kicked' | 'full' | 'replaced' };

export type ClientMsg =
  | { t: 'join'; name: string; hostKey?: string }
  /** `since` is the last line this phone has all of. */
  | { t: 'resume'; token: string; since?: number }
  /** Whether this phone's line is poor, so that it is sent less. */
  | { t: 'line'; weak: boolean }
  | { t: 'leave' }
  | { t: 'name'; name: string }
  | { t: 'gps'; gps: Gps }
  /** Percent, or null while there is enough left. */
  | { t: 'battery'; low: number | null }
  | { t: 'stops'; on: boolean }
  | { t: 'archive'; on: boolean }
  | { t: 'noise'; noise: Noise }
  | { t: 'mute'; on: boolean }
  /** For the host. See the event. */
  | { t: 'try' }
  | { t: 'loc'; lat: number; lng: number; acc: number }
  /** Where this phone was while it had no signal, by server time. Only the replay and the distance use it. */
  | { t: 'trail'; steps: Track }
  | { t: 'settings'; patch: Partial<Settings> }
  | { t: 'zone'; zone: Zone }
  | { t: 'pin'; id: string; pin: Pin }
  | { t: 'role'; id: string; role: Role }
  /** Yourself, or anyone if you are the host. */
  | { t: 'team'; id: string; team: number }
  /** The host deals everyone out again, and the score starts from nothing. */
  | { t: 'shuffle' }
  /** The host picks the team that hunts next. */
  | { t: 'hunting'; team: number }
  /** By the host, or anyone in it. Nothing gives it back its colour. */
  | { t: 'teamName'; team: number; name: string }
  /** By the host, before the game. Nothing takes them away. */
  | { t: 'houseRules'; text: string }
  /** By the host, before the game: when it is. 0 is as soon as everyone is there. */
  | { t: 'meet'; at: number }
  /** Where to reach this browser about a planned game, or null to be left alone. */
  | { t: 'remind'; to: PushTo | null }
  | { t: 'kick'; id: string }
  /** The host lets somebody else be it, and plays on. */
  | { t: 'host'; id: string }
  /** The host adds `MORE_TIME` minutes to a game that is on. */
  | { t: 'longer' }
  /** The host says whether somebody new is who they were called after, on another phone. */
  | { t: 'same'; id: string; yes: boolean }
  | { t: 'bots'; n: number }
  | { t: 'start' }
  | { t: 'end' }
  | { t: 'again' }
  | { t: 'pause'; help?: boolean }
  | { t: 'ok' }
  | { t: 'carryOn' }
  | { t: 'catch'; tag?: string }
  /** By whom, if the phones cannot tell. */
  | { t: 'caught'; by?: string }
  /** Freeze tag: the code on a frozen friend's phone. */
  | { t: 'free'; tag: string }
  /** A hunter says who they caught, without a code. */
  | { t: 'claim'; id: string }
  /** The runner's answer to that. */
  | { t: 'answer'; by: string; yes: boolean }
  | { t: 'judge'; by: string; id: string; yes: boolean }
  /** Whether this phone can use Bluetooth to check catches. */
  | { t: 'witness'; on: boolean }
  /** Runners only: the hunters' beacons just heard, and how strongly, in dBm. */
  | { t: 'heard'; heard: [beacon: string, dbm: number][] }
  | { t: 'ghost' }
  | { t: 'decoy'; at: LatLng }
  | { t: 'scan' }
  /** A hunter asks about the last ping. */
  | { t: 'question'; ask: Ask }
  | { t: 'say'; what: Saying }
  | { t: 'mark'; at: LatLng | null }
  | { t: 'text'; to: Channel; text: string }
  | { t: 'talk'; to: Channel; on: boolean }
  /** Asks to be allowed to talk to everyone, or takes it back. */
  | { t: 'ask'; on: boolean }
  /** The host lets someone talk to everyone, turns them down, or takes it back. */
  | { t: 'grant'; id: string; ok: boolean }
  | { t: 'replay' };

/**
 * A message that has to get through is numbered, and is sent again until the server says it has it. The numbers only go up,
 * so the server can tell when it gets one twice. `when` is when it was written or done, in the server's time, because it can be on
 * its way for long too. A phone that does not know the server's time leaves it out.
 */
export type Sent = ClientMsg & { n?: number; when?: number };
/** The most seconds that any message waits. */
export const LONGEST_WAIT = 600;
/** The most messages in one letter. */
export const LETTER_PART = 40;

/**
 * Everything a phone has to say, in one request, for when there is too little signal to keep a line open. The answer has
 * everything that it needs to know.
 */
export interface Letter {
  loc?: { lat: number; lng: number; acc: number };
  heard?: [beacon: string, dbm: number][];
  steps?: Track;
  sent?: Sent[];
  since?: number;
}
export interface Answer {
  state: StateMsg;
  lines: Line[];
  got: number;
  /** The steps have arrived, up to this one. */
  kept?: number;
  /** What the server would not do, and why. */
  problems: string[];
}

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
/** Where runners have to keep moving: how many metres from where they were is somewhere else, and how long before it is too late they hear. */
export const LINGER_RANGE = 30;
export const LINGER_WARNING = 60_000;

export const OBJECTIVE_RANGE = 25;
export const OBJECTIVE_HOLD = 15_000;
export const OBJECTIVES_OPEN = 3;

/** How close a free runner must stay to a caught one, in metres, and for how long. */
export const RESCUE_RANGE = 15;
export const RESCUE_HOLD = 10_000;
/** How long nobody can catch them again, so that a hunter cannot simply wait there. They cannot free anyone else either. */
export const RESCUE_SAFE = 20_000;

/** How close the phones must be for a hunter to say who they caught, on top of how vague their GPS is, in metres. */
export const CLAIM_RANGE = 15;
/** How long a runner has to answer that, and how long whoever decides it has after that. */
export const CLAIM_ASK = 20_000;
export const CLAIM_JUDGE = 60_000;
/** The same where signal comes and goes. */
export const askTime = (patchy: boolean) => (patchy ? 60_000 : CLAIM_ASK);
export const judgeTime = (patchy: boolean) => (patchy ? 120_000 : CLAIM_JUDGE);
/** After one that came to nothing. Without a wait, naming people would be a way to find them. */
export const CLAIM_WAIT = 30_000;
/** Bluetooth at least this strong is two phones within about an arm's length or two, in dBm. */
export const TOUCH_DBM = -68;
/** A pocket or a body in between makes it weaker. When a hunter names someone and GPS has them near too, this will do. */
export const NEAR_DBM = -75;
/** Automatic catches: how close by GPS, in metres, how far to have got away, and how long it takes. */
export const GRAB_RANGE = 10;
export const GRAB_FREE = 15;
export const GRAB_HOLD = 5_000;

/** Indoors: a hunter's Bluetooth at least this strong is somewhere near, and at `TOUCH_DBM` it is right there. */
export const WARM_DBM = -82;
/** Whoever was it in tag is safe for this long, so that nobody tags straight back. */
export const TAG_SAFE = 10_000;
/** When sides change because nobody was caught, the new runners get this long to get away. */
export const SWAP_SAFE = 30_000;

export const LINE_LENGTH = 140;
export const HOUSE_RULES_LENGTH = 200;
/** What somebody can say in one go, talking fast. */
export const SAID_LENGTH = 1000;
/** How many lines the server keeps for people who come back. */
export const LINES_KEPT = 100;
/** The newest of each kind, because people say more than they write, and it must not push out what was written. */
export function newest<L extends Line>(lines: L[]): L[] {
  const room = { said: LINES_KEPT, written: LINES_KEPT };
  return [...lines].reverse().filter((l) => room[l.said ? 'said' : 'written']-- > 0).reverse();
}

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
