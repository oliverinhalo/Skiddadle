import { TEAM_NAMES } from './teams';

/** What is played indoors. Outdoors it is always the first. */
export const PLAYS = ['hide', 'tag', 'freeze', 'sardines'] as const;
export type Play = (typeof PLAYS)[number];

export interface Settings {
  /** Minutes of hunting, after the head start. */
  duration: number;
  /** 0 picks a number to suit the size of the group. */
  hunters: number;
  /** Seconds between runner pings. */
  pingEvery: number;
  /** Seconds runners get before hunters are released. */
  headStart: number;
  /** Number of times the zone closes. 0 keeps it still. */
  shrinks: number;
  /** Final size as a percentage of the starting radius. */
  finalPct: number;
  /** Whether each new circle can drift off centre. */
  wander: boolean;
  /** Runners see hunters live. */
  huntersLive: boolean;
  /** Runners see each other. */
  runnersTogether: boolean;
  /** How many teams there are. 0 is everyone for themselves. */
  teams: number;
  /** Caught runners switch sides rather than sit out. See `infectionOn`. */
  infection: boolean;
  /** Caught runners wait where they were caught, and a free runner can let them go. See `rescueOn`. */
  rescue: boolean;
  /** One runner is the VIP, and only the runners know who. Catching that one wins the game. See `vipOn`. */
  vip: boolean;
  /** Seconds outside the zone before the penalty lands. */
  grace: number;
  penalty: 'reveal' | 'out';
  /** Minutes a runner can stay in one place. After that hunters see them live, until they move on. 0 is as long as they like. */
  linger: number;
  /** Uses of each power-up per player. 0 turns them off. */
  powerups: number;
  /** Supply drops land during the game, and the first player there gets a power-up. */
  drops: boolean;
  /** Now and then something happens to everyone at once. See `Surprise`. */
  surprises: boolean;
  /** Spots the runners must take before time is up, or the hunters win. 0 is a plain game. */
  objectives: number;
  /** Hunters get a direction and a distance at each ping, and no spot on the map. */
  compassOnly: boolean;
  /** Hunters see nothing of a ping, and ask about it instead. Not together with `compassOnly`. */
  questions: boolean;
  /** Staying right next to a runner for a few seconds catches them, with nobody pressing anything. */
  autoCatch: boolean;
  /** What people say out loud goes to a speech model, and comes up as text for whoever could hear it. */
  captions: boolean;
  /** No map, no zone and no location: phones are found by ear. See `tidyIndoors` for what that leaves out. */
  indoors: boolean;
  play: Play;
  /** Minutes without a catch after which sides change. 0 never does that. */
  swap: number;
  /** For places with poor signal: the rules wait for phones that cannot be reached. The host can turn it on during a game too. */
  patchy: boolean;
}

export const DEFAULTS: Settings = {
  duration: 30,
  hunters: 0,
  pingEvery: 120,
  headStart: 120,
  shrinks: 4,
  finalPct: 15,
  wander: true,
  huntersLive: true,
  runnersTogether: true,
  teams: 0,
  infection: true,
  rescue: false,
  vip: false,
  grace: 20,
  penalty: 'reveal',
  linger: 0,
  powerups: 1,
  drops: true,
  surprises: false,
  objectives: 0,
  compassOnly: false,
  questions: false,
  autoCatch: false,
  captions: true,
  indoors: false,
  play: 'hide',
  swap: 0,
  patchy: false,
};

export const RANGES = {
  duration: [5, 180],
  hunters: [0, 20],
  pingEvery: [10, 1800],
  headStart: [0, 900],
  shrinks: [0, 8],
  finalPct: [5, 80],
  grace: [5, 120],
  linger: [0, 30],
  powerups: [0, 5],
  objectives: [0, 12],
  teams: [0, TEAM_NAMES.length],
  swap: [0, 30],
} as const satisfies Partial<Record<keyof Settings, readonly [number, number]>>;

export const PRESETS: { id: string; name: string; settings: Partial<Settings> }[] = [
  {
    id: 'classic',
    name: 'Classic',
    settings: { duration: 30, pingEvery: 120, headStart: 120, shrinks: 4, finalPct: 15 },
  },
  {
    id: 'blitz',
    name: 'Blitz',
    settings: { duration: 10, pingEvery: 30, headStart: 45, shrinks: 3, finalPct: 15 },
  },
  {
    id: 'epic',
    name: 'Epic',
    settings: { duration: 90, pingEvery: 300, headStart: 300, shrinks: 6, finalPct: 10 },
  },
];

/** The way it is played indoors, or null outdoors. */
export const playOf = (s: Pick<Settings, 'indoors' | 'play'>): Play | null => (s.indoors ? s.play : null);

/** How each way to play indoors begins. The host can change all of it afterwards. */
export const INDOORS = {
  hide: { duration: 15, pingEvery: 60, headStart: 60, swap: 5, infection: true },
  tag: { duration: 10, pingEvery: 60, headStart: 20, swap: 5, infection: false },
  freeze: { duration: 10, pingEvery: 60, headStart: 30, swap: 5, infection: false },
  sardines: { duration: 15, pingEvery: 120, headStart: 60, swap: 0, infection: false },
} as const satisfies Record<Play, Partial<Settings>>;

/** Only one hides in sardines, and everyone else looks for them. */
const wanted = (s: Settings, players: number) => (s.play === 'sardines' ? players : s.hunters || Math.round(players / 5));

/** How many hunters a game of this many players starts with. */
export const huntersFor = (s: Settings, players: number) => Math.max(1, Math.min(wanted(s, players), players - 1));

/** The same once the host has picked sides, by the mark next to everyone who plays. Whoever is picked to hunt hunts, however many that are. */
export function huntersAmong(s: Settings, pins: string[]): number {
  const marked = (pin: string) => pins.filter((p) => p === pin).length;
  const picked = marked('hunter');
  return picked + Math.min(marked('auto'), Math.max(0, huntersFor(s, pins.length) - picked));
}

/** Not where everyone plays for themselves. */
export const mayTeam = (s: Settings) => !s.indoors || s.play === 'hide' || s.play === 'freeze';

/** The fewest people it takes. */
export const playersNeeded = (s: Settings) => (s.play === 'sardines' ? 3 : 2);

/** At most one a minute, so that a short game with a lot of them can still be won. */
export const objectivesFor = (s: Settings) => Math.min(s.objectives, s.duration);

/** Minutes that the host can add to a game that is on, as often as the longest game allows. */
export const MORE_TIME = 5;
export const mayBeLonger = ({ hideUntil, endsAt }: { hideUntil: number; endsAt: number }) => endsAt - hideUntil + MORE_TIME * 60_000 <= RANGES.duration[1] * 60_000;

/** Nobody hunts against their own team. */
export const infectionOn = (s: Settings) => s.infection && !s.teams;

/** Nobody waits to be set free in a game where caught runners change sides. */
export const rescueOn = (s: Settings) => s.rescue && !infectionOn(s);

/** A runner who became a hunter would tell the others who it is, and rival teams have nobody to protect together. */
export const vipOn = (s: Settings) => s.vip && !s.teams && !infectionOn(s);

/** A house has no zone to draw, and nothing in it has a place on a map. */
function tidyIndoors(s: Settings) {
  Object.assign(s, { shrinks: 0, linger: 0, objectives: 0, drops: false, surprises: false, compassOnly: false, questions: false, autoCatch: false, rescue: s.play === 'freeze' });
  if (s.play === 'hide') return;
  s.infection = false;
  if (s.play === 'freeze') return;
  // Everyone for themselves, because sides change hands all the time.
  s.vip = false;
  s.teams = 0;
  if (s.play === 'sardines') s.swap = 0;
}

/** What another place or another way to play starts from, before whatever else was asked for. */
function moved(current: Settings, patch: object): Settings {
  const { indoors = current.indoors, play = current.play } = patch as Partial<Settings>;
  const next: Settings = { ...current, indoors: indoors === true };
  if (next.indoors && PLAYS.includes(play)) next.play = play;
  if (!next.indoors) next.play = 'hide';
  if (next.indoors === current.indoors && next.play === current.play) return next;
  if (next.indoors) return Object.assign(next, INDOORS[next.play]);
  const { teams, hunters, vip, powerups, captions, patchy } = current;
  return { ...DEFAULTS, teams, hunters, vip, powerups, captions, patchy };
}

/** Applies untrusted changes, dropping unknown keys and clamping the rest. */
export function mergeSettings(current: Settings, patch: unknown): Settings {
  if (!patch || typeof patch !== 'object') return { ...current };
  const next = moved(current, patch);
  const out = next as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(DEFAULTS, key) || key === 'indoors' || key === 'play') continue;
    if (Object.hasOwn(RANGES, key)) {
      const [min, max] = RANGES[key as keyof typeof RANGES];
      if (typeof value === 'number' && Number.isFinite(value)) {
        out[key] = Math.min(max, Math.max(min, Math.round(value)));
      }
    } else if (key === 'penalty') {
      if (value === 'reveal' || value === 'out') out[key] = value;
    } else if (typeof value === 'boolean') {
      out[key] = value;
    }
  }
  // One team has nobody to play against.
  if (next.teams === 1) next.teams = 0;
  // Each is another answer to what a ping tells the hunters. The one that was there makes way.
  if (next.questions && next.compassOnly) next[current.questions ? 'questions' : 'compassOnly'] = false;
  if (next.indoors) tidyIndoors(next);
  return next;
}
