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
  /** Caught runners switch sides rather than sit out. */
  infection: boolean;
  /** Caught runners wait where they were caught, and a free runner can let them go. See `rescueOn`. */
  rescue: boolean;
  /** Seconds outside the zone before the penalty lands. */
  grace: number;
  penalty: 'reveal' | 'out';
  /** Uses of each power-up per player. 0 turns them off. */
  powerups: number;
  /** Supply drops land during the game, and the first player there gets a power-up. */
  drops: boolean;
  /** Spots the runners must take before time is up, or the hunters win. 0 is a plain game. */
  objectives: number;
  /** Hunters get a direction and a distance at each ping, and no spot on the map. */
  compassOnly: boolean;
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
  infection: true,
  rescue: false,
  grace: 20,
  penalty: 'reveal',
  powerups: 1,
  drops: true,
  objectives: 0,
  compassOnly: false,
};

export const RANGES = {
  duration: [5, 180],
  hunters: [0, 20],
  pingEvery: [10, 1800],
  headStart: [0, 900],
  shrinks: [0, 8],
  finalPct: [5, 80],
  grace: [5, 120],
  powerups: [0, 5],
  objectives: [0, 12],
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

/** How many hunters a game of this many players starts with. */
export const huntersFor = (s: Settings, players: number) =>
  Math.max(1, Math.min(s.hunters || Math.round(players / 5), players - 1));

/** At most one a minute, so that a short game with a lot of them can still be won. */
export const objectivesFor = (s: Settings) => Math.min(s.objectives, s.duration);

/** Nobody waits to be set free in a game where caught runners change sides. */
export const rescueOn = (s: Settings) => s.rescue && !s.infection;

/** Applies untrusted changes, dropping unknown keys and clamping the rest. */
export function mergeSettings(current: Settings, patch: unknown): Settings {
  const next: Settings = { ...current };
  if (!patch || typeof patch !== 'object') return next;
  const out = next as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(DEFAULTS, key)) continue;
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
  return next;
}
