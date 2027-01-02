import type { LogEntry, PowerUp, Proof, PublicPlayer, Role } from '../shared/protocol';
import { MORE_TIME, type Play } from '../shared/settings';
import type { Team } from '../shared/teams';
import { listed } from './listed';
import { SURPRISE } from './surprise';
import { clock } from './ui/format';

/** What a log needs to know of somebody. */
export type LoggedPlayer = Pick<PublicPlayer, 'id' | 'name' | 'startRole' | 'catches' | 'distance' | 'caughtAt' | 'caughtBy' | 'caughtHow' | 'caughtProof' | 'team' | 'it'>;

/** How a catch was settled, unless the runner simply agreed or showed their code. */
const SETTLED: Partial<Record<Proof, string>> = {
  phones: ', phones side by side', near: ', who stayed close', judge: ', after a ruling',
};
const PROVEN: Partial<Record<Proof, string>> = {
  phones: ', phones side by side', near: ' by staying close', judge: ', after a ruling',
};
export const PRIZE: Record<PowerUp, string> = { ghost: 'a ghost', decoy: 'a decoy', scan: 'a scan' };
/** What the host did with somebody. It goes on from "Bob was" or "You were". */
export const SIDES: Record<Role, string> = { hunter: 'made a hunter by the host', runner: 'made a runner by the host', out: 'taken out by the host' };

interface Round<P> {
  players: P[];
  startedAt: number;
  winner: string | null;
  practice: boolean;
  /** Only indoors. */
  play?: Play | null;
  winners?: string[] | null;
  log?: LogEntry[];
}

/** In tag and sardines nobody is caught for good. */
function fateInTurns(p: LoggedPlayer, { play, log, startedAt, players }: Round<LoggedPlayer>): string | null {
  if (p.caughtHow === 'left' || (play !== 'tag' && play !== 'sardines')) return null;
  if (play === 'tag') return p.it && p.it.time > 0 ? `It for ${clock(p.it.time)}` : 'Never it';
  if (p.startRole === 'hunter') return players.filter((q) => q.startRole === 'hunter').length === 1 ? 'The last one looking' : 'Still looking';
  const found = log?.find((e) => e.kind === 'spotted' && e.id === p.id);
  if (found || p.catches) return `Found them${found ? ` at ${clock(found.at - startedAt)}` : ''}`;
  return players.some((q) => q.startRole === 'runner' && q.catches) ? 'Hid first' : 'Never found';
}

/** How the round went for one player, such as "Caught at 3:20 by Ada". */
export function fateOf(p: LoggedPlayer, round: Round<LoggedPlayer>): string {
  if (p.startRole === 'out') return 'Referee';
  const turns = fateInTurns(p, round);
  if (turns) return turns;
  if (p.startRole === 'hunter') return `${p.catches} caught`;
  if (p.caughtAt === null) return round.winner === 'runners' ? 'Got away' : 'Not caught';
  const at = clock(p.caughtAt - round.startedAt);
  if (p.caughtHow === 'left') return `Left after ${at}`;
  if (p.caughtHow === 'zone') return `Zone got them at ${at}`;
  const by = round.players.find((q) => q.id === p.caughtBy)?.name;
  return `${round.play === 'freeze' ? 'Frozen' : 'Caught'} at ${at}${by ? ` by ${by}` : ''}${(!round.practice && p.caughtProof && SETTLED[p.caughtProof]) || ''}`;
}

export interface LogLine {
  /** Milliseconds since the start. */
  at: number;
  text: string;
  /** Whose news it is. The rest is about the game itself. */
  side?: 'hunter' | 'runner';
  /** What people will look for: catches, and friends set free. */
  big?: boolean;
}

/** Enough of a player to tell a game by. */
type Named = Pick<LoggedPlayer, 'id' | 'name' | 'startRole' | 'catches'>;

/** Who won, in a few words. */
export function headline({ play, winner, winners, players }: Pick<Round<Named>, 'play' | 'winner' | 'winners' | 'players'>): string {
  if (play === 'sardines') {
    const looking = players.filter((p) => p.startRole === 'hunter');
    if (winners && winners.length > 1 && looking.length === 1) return `${looking[0].name} was last`;
    return players.some((p) => p.startRole === 'runner' && p.catches) ? 'Time is up' : 'Never found';
  }
  if (!winners) return winner === 'hunters' ? 'Hunters win' : 'Runners win';
  const names = winners.flatMap((id) => players.find((p) => p.id === id)?.name ?? []);
  return names.length > 2 ? `${names.length} winners` : names.length ? `${listed(names)} ${names.length > 1 ? 'win' : 'wins'}` : 'Nobody wins';
}

const STARTS: Partial<Record<Play, string>> = { tag: 'The chase began', sardines: 'The search began' };

/** The log in words, from the start to the finish. */
export function logLines(round: Round<Named> & {
  log: LogEntry[]; teams: Pick<Team, 'name'>[] | null; endedAt: number;
}): LogLine[] {
  const name = (id: string | null) => round.players.find((p) => p.id === id)?.name ?? 'Someone';
  const { play } = round;
  const vip = round.log.findLast((e) => e.kind === 'vip');
  const words = (e: LogEntry): Omit<LogLine, 'at'> => {
    switch (e.kind) {
      case 'released': return { text: (play && STARTS[play]) ?? 'The hunters set off' };
      case 'closing': return { text: 'The zone began to close' };
      case 'caught': {
        const prize = vip?.id === e.id && vip.at <= e.at;
        const who = name(e.id) + (prize ? ', the VIP' : '');
        return e.by ? { text: `${name(e.by)} caught ${who}${(!round.practice && !prize && e.proof && PROVEN[e.proof]) || ''}`, side: 'hunter', big: true }
          : { text: e.how === 'zone' ? `The zone got ${who}` : `${name(e.id)} was caught`, side: 'hunter', big: true };
      }
      case 'freed': return { text: `${name(e.by)} set ${name(e.id)} free`, side: 'runner', big: true };
      case 'taken': return { text: `${name(e.id)} took an objective, ${e.left ? `${e.left} to go` : 'the last one'}`, side: 'runner' };
      case 'side': return { text: `${name(e.id)} was ${SIDES[e.role]}` };
      case 'left': return { text: `${name(e.id)} left` };
      case 'vip': return { text: `The VIP was ${name(e.id)}`, side: 'runner' };
      case 'quiet': return { text: `${name(e.id)} lost signal` };
      case 'heard': return { text: `${name(e.id)} had signal again` };
      case 'scan': return { text: play ? `${name(e.id)} made every phone squeak` : `${name(e.id)} used a scan`, side: 'hunter' };
      case 'ghost': return { text: `${name(e.id)} ${play ? 'kept quiet for a squeak' : 'slipped a ping'}`, side: 'runner' };
      case 'decoy': return { text: `${name(e.id)} sent the hunters to a decoy`, side: 'runner' };
      case 'exposed': return { text: `${name(e.id)} ${e.lingers ? 'stayed in one place for too long' : e.off ? 'was somewhere off limits' : 'was outside the zone'}, for hunters to see` };
      case 'looted': return { text: `${name(e.id)} took the supply drop: ${PRIZE[e.what]}`, side: e.what === 'scan' ? 'hunter' : 'runner' };
      case 'surprise': return { text: SURPRISE[e.what] };
      case 'paused': return { text: e.help ? `${name(e.id)} asked for help` : `${name(e.id)} paused the game` };
      case 'resumed': return { text: 'The game went on' };
      case 'longer': return { text: `${name(e.id)} added ${MORE_TIME} minutes` };
      case 'wiped': return { text: `Everyone in ${round.teams?.[e.team]?.name ?? 'one team'} was caught` };
      case 'it': return e.by ? { text: `${name(e.by)} tagged ${name(e.id)}`, side: 'hunter', big: true } : { text: `${name(e.id)} was it next`, side: 'hunter' };
      case 'spotted': return { text: `${name(e.id)} found them, ${e.left === 1 ? 'one' : e.left} still looking`, side: 'runner', big: true };
      case 'swapped': return { text: `Nobody was caught, so ${name(e.hunter)} and ${name(e.runner)} swapped`, big: true };
      case 'sides': return { text: `Nobody was caught, so it was the turn of ${round.teams?.[e.team]?.name ?? 'another team'} to hunt`, big: true };
    }
  };
  return [
    { at: 0, text: 'The game began' },
    ...round.log.map((e) => ({ at: Math.max(0, e.at - round.startedAt), ...words(e) })),
    {
      at: round.endedAt - round.startedAt, big: true,
      ...(round.winners ? { text: play === 'sardines' ? headline(round) : `${headline(round).replace(/ wins?$/, ' won')}` }
        : round.winner === 'hunters' ? { text: 'The hunters won', side: 'hunter' as const } : { text: 'The runners won', side: 'runner' as const }),
    },
  ];
}
