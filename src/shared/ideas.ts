import { DEFAULTS, type Settings } from './settings';

/** Games that go well together, for a host who does not want to go through every rule. Only outdoors. */
export const IDEAS: { name: string; what: string; settings: Partial<Settings> }[] = [
  {
    name: 'Heist',
    what: 'Runners take 6 spots before time is up. Whoever is caught waits until a friend frees them.',
    settings: { duration: 30, objectives: 6, rescue: true, infection: false },
  },
  {
    name: 'Bodyguard',
    what: 'One runner is the VIP. Hunters win by catching that one, and nobody tells them who it is.',
    settings: { duration: 20, pingEvery: 60, vip: true, infection: false, teams: 0 },
  },
  {
    name: 'Detectives',
    what: 'Hunters see no spots. They ask questions, and their map goes dark where nobody can be.',
    settings: { duration: 45, pingEvery: 180, questions: true },
  },
  {
    name: 'Compass hunt',
    what: 'Each ping gives hunters a direction and a distance, and nothing on the map.',
    settings: { duration: 20, pingEvery: 60, compassOnly: true },
  },
  {
    name: 'Keep moving',
    what: 'Stay in one place for 3 minutes and hunters see you live until you move on.',
    settings: { duration: 20, pingEvery: 120, linger: 3 },
  },
  {
    name: 'Last one standing',
    what: 'The zone closes to almost nothing. Step outside and you are caught, and whoever is caught hunts.',
    settings: { duration: 20, pingEvery: 60, shrinks: 8, finalPct: 5, penalty: 'out', teams: 0 },
  },
  {
    name: 'Blackout',
    what: 'Nobody is on the map live, not even the hunters. Both sides only get pings of each other.',
    settings: { duration: 20, pingEvery: 60, huntersLive: false, runnersTogether: false },
  },
  {
    name: 'Chaos',
    what: 'Every few minutes something happens to everyone: the lights go on, fog comes up, or hunters vanish.',
    settings: { duration: 20, pingEvery: 60, surprises: true, powerups: 2 },
  },
];

/** What is about the people and the place, and not about the game, stays as the host has it. */
const { hunters, teams, captions, patchy, indoors, play, ...PLAIN } = DEFAULTS;

/** All that an idea sets. Everything it does not name goes back to how it was at first. */
export const ideaRules = ({ settings }: (typeof IDEAS)[number]): Partial<Settings> => ({ ...PLAIN, ...settings });

/** The idea that is being played, until the host changes something about it. */
export const ideaOf = (s: Settings) => (s.indoors ? undefined
  : IDEAS.find((it) => Object.entries(ideaRules(it)).every(([key, value]) => s[key as keyof Settings] === value)));
