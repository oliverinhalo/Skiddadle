import { type Role, SURPRISES, SURPRISE_LASTS, type Surprise } from '../shared/protocol';
import type { Settings } from '../shared/settings';

/** What each of them is, for the log and for the rules. */
export const SURPRISE: Record<Surprise, string> = {
  lights: 'The lights went on',
  vanish: 'The hunters vanished',
  fog: 'Fog came up',
  gift: 'Everyone got a power-up',
};

/** What it means for whoever reads it. Somebody who only watches gets both sides. */
export function surpriseNews(what: Surprise, role: Role): string {
  const runner = role === 'runner', hunter = role === 'hunter';
  switch (what) {
    case 'lights':
      return `Lights on. ${runner ? 'Hunters see you live' : hunter ? 'You see every runner live' : 'Hunters see every runner live'} for ${SURPRISE_LASTS.lights / 1000} seconds.`;
    case 'vanish':
      return `${runner ? 'The hunters are off your map' : hunter ? 'Runners cannot see you' : 'Runners cannot see the hunters'} for a minute.`;
    case 'fog': return 'Fog. The next ping finds nobody.';
    case 'gift': return runner || hunter ? 'A gift. Everyone has one more power-up.' : 'Everyone got one more power-up.';
  }
}

/** While it lasts, in a few words beside the time that is left. */
export function surpriseBand(what: Surprise, role: Role): [title: string, note: string] {
  const runner = role === 'runner', hunter = role === 'hunter';
  if (what === 'lights') return ['Lights on', runner ? 'Hunters see you live' : hunter ? 'You see every runner live' : 'Hunters see every runner live'];
  if (what === 'vanish') return runner ? ['Hunters vanished', 'They are not on your map'] : ['Out of sight', hunter ? 'Runners cannot see you' : 'Runners cannot see the hunters'];
  return ['Fog', 'The next ping finds nobody'];
}

const MAY: Record<Surprise, string> = {
  lights: 'hunters see every runner live for a moment', vanish: 'hunters vanish from the map', fog: 'a ping finds nobody', gift: 'everyone gets a power-up',
};
/** For the rules in the lobby, which promise nothing that the other rules rule out. */
export function surpriseRule(s: Pick<Settings, 'compassOnly' | 'questions' | 'huntersLive'>): string {
  const may = SURPRISES.filter((it) => (it === 'lights' ? !s.compassOnly && !s.questions : it === 'vanish' ? s.huntersLive : true)).map((it) => MAY[it]);
  return `Surprises. Every few minutes ${may.slice(0, -1).join(', ')} or ${may.at(-1)}.`;
}
