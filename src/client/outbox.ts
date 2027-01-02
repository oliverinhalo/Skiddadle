import { type ClientMsg, LETTER_PART, LONGEST_WAIT, type Sent, type StateMsg } from '../shared/protocol';
import { store } from './platform';

/**
 * What somebody did that the server has not said it has. With no signal it stays here, also if the page closes, and goes
 * out when there is some. A line can also die with something in it, so everything is sent again until there is an answer.
 */

/** Something done, when that was, and until when it is worth sending. In this phone's own time. */
export interface Unsent {
  n: number;
  at: number;
  until: number;
  m: ClientMsg;
}

const LONG = LONGEST_WAIT;
/** How many seconds each is worth sending for. Anything else goes at once or not at all, because there will be a newer one. */
const WORTH: Partial<Record<ClientMsg['t'], number>> = {
  text: LONG, catch: LONG, caught: LONG, free: LONG, ok: LONG,
  mark: 180, role: 180, kick: 180, host: 180, same: 180, ask: 180, grant: 180, answer: 180, judge: 180,
  settings: 180, zone: 180, pin: 180, team: 180, hunting: 180, teamName: 180, houseRules: 180, meet: 180, remind: 180, name: 180, archive: 180, noise: 180, bots: 180,
  // By then the host or the hunter has seen that nothing came of it, and may want something else.
  claim: 60, carryOn: 60, longer: 60, end: 60, again: 60, scan: 45, start: 20, shuffle: 20,
};
/** With these it matters when that was: what was written shows its age, and a catch has to be from before time was up. */
const DATED: ClientMsg['t'][] = ['text', 'catch', 'caught', 'claim'];
/** These are for the next ping, or about the last one, and the one after that is another matter. */
const FOR_PING = ['ghost', 'decoy', 'question'];

export function worth(m: ClientMsg, state: StateMsg | null, now: number): number {
  if (FOR_PING.includes(m.t)) return state ? Math.max(0, state.game.nextPing - now) : 0;
  // A call for help is never too late. A pause is.
  if (m.t === 'pause') return (m.help ? LONG : 60) * 1000;
  // Only bots are caught without a code, and they will have walked on.
  if (m.t === 'catch' && m.tag === undefined) return 0;
  return (WORTH[m.t] ?? 0) * 1000;
}

/** What it is called, for telling somebody that it never got there. */
const NAME: Partial<Record<ClientMsg['t'], string>> = {
  text: 'message', catch: 'catch', free: 'code', claim: 'catch', mark: 'mark', scan: 'scan', ghost: 'ghost', decoy: 'decoy', question: 'question', pause: 'pause',
};
export const called = (m: ClientMsg) => NAME[m.t] ?? 'last tap';

/** Two of these with the same key are the same thing done again, and only the last one counts. */
function keyOf(m: ClientMsg): string | null {
  switch (m.t) {
    case 'text': case 'catch': case 'free': return null;
    case 'pin': case 'role': case 'kick': case 'same': case 'team': case 'grant': return `${m.t} ${m.id}`;
    case 'answer': case 'judge': return `${m.t} ${m.by}`;
    case 'teamName': return `${m.t} ${m.team}`;
    case 'question': return `${m.t} ${m.ask}`;
    default: return m.t;
  }
}

interface Kept {
  code: string;
  list: Unsent[];
}

export class Outbox {
  list: Unsent[] = [];
  private last = 0;
  private stored = false;

  /** Null when there is no room for more. Only what cannot have left yet may be replaced. */
  add(m: ClientMsg, ms: number, stuck: boolean, now = Date.now()): Unsent | null {
    const key = stuck ? keyOf(m) : null;
    const same = key === null ? undefined : this.list.find((u) => keyOf(u.m) === key);
    if (same) {
      if (same.m.t === 'settings' && m.t === 'settings') m = { t: 'settings', patch: { ...same.m.patch, ...m.patch } };
      this.list = this.list.filter((u) => u !== same);
    }
    // More than this at once, and the server would take it for a flood.
    if (this.list.length >= LETTER_PART / 2) return null;
    const one = { n: (this.last = Math.max(now, this.last + 1)), at: now, until: now + ms, m };
    this.list = [...this.list, one];
    return one;
  }

  /** The server has everything up to this one. */
  got(n: number) {
    this.last = Math.max(this.last, n);
    if (this.list.some((u) => u.n <= n)) this.list = this.list.filter((u) => u.n > n);
  }

  /** Drops what is no longer worth sending, and says what that was. */
  late(now = Date.now()): Unsent[] {
    const late = this.list.filter((u) => now >= u.until);
    if (late.length) this.list = this.list.filter((u) => now < u.until);
    return late;
  }

  /** As it goes to the server, whose clock is this much ahead. Null is not known yet. */
  due = (ahead: number | null): Sent[] => this.list.map((u) => this.wrap(u, ahead));
  wrap = ({ n, at, m }: Unsent, ahead: number | null): Sent => ({ ...m, n, ...(ahead !== null && DATED.includes(m.t) && { when: at + ahead }) });

  clear() {
    this.list = [];
  }

  /** The page may be closed before there is signal. */
  save(code: string | null) {
    if (code && this.list.length) this.stored = store.set('unsent', { code, list: this.list } satisfies Kept);
    else if (this.stored) {
      store.drop('unsent');
      this.stored = false;
    }
  }

  load(code: string) {
    const kept = store.get<Kept | null>('unsent', null);
    this.stored = !!kept;
    this.list = kept?.code === code && Array.isArray(kept.list) ? kept.list : [];
    this.last = Math.max(this.last, ...this.list.map((u) => u.n));
    this.late();
  }
}
