import { type CSSProperties, type ReactNode, useState } from 'react';
import { NAME_LENGTH, type PublicPlayer, type StateMsg } from '../../shared/protocol';
import { net } from '../net';
import { type Standing, evenRounds, standings } from '../teams';
import { Sheet } from '../ui/kit';
import './teams.css';

export const teamColour = (id: number) => ({ '--team': `var(--team-${id})` }) as CSSProperties;
const people = (n: number) => (n === 1 ? '1 player' : `${n} players`);

/** Everyone in the lobby, under the name of their team. */
export function TeamGroups({ state, row, shown }: { state: StateMsg; row: (p: PublicPlayer) => ReactNode; shown: (list: PublicPlayer[]) => PublicPlayer[] }) {
  const { game, you, players } = state;
  const [naming, setNaming] = useState<number | null>(null);
  const { list, hunting } = game.teams!;
  const mine = players.find((p) => p.id === you.id)?.team;
  return <>
    {list.map((t, i) => {
      const members = players.filter((p) => p.team === i);
      const title = <><b>{t.name}</b><small>{[people(members.length), game.rounds > 0 && `${t.points} point${t.points === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</small></>;
      return (
        <div key={i} className="team" role="group" aria-label={t.name} style={teamColour(i)}>
          <div className="team-head">
            <span className="who">
              {you.host || mine === i
                ? <button type="button" className="edit" aria-label={`${t.name}, ${people(members.length)}. Change the name of this team.`} onClick={() => setNaming(i)}>{title}</button>
                : title}
            </span>
            {i === hunting ? <span className="pin"><i className="mark hunter" /> Hunts</span>
              : you.host ? <button type="button" className="pin" aria-label={`${t.name} runs. Let them hunt.`} onClick={() => net.send({ t: 'hunting', team: i })}>Runs</button>
              : <span className="pin">Runs</span>}
          </div>
          {members.length ? <ul className="players">{shown(members).map(row)}</ul> : <p className="aside nobody">Nobody yet</p>}
        </div>
      );
    })}
    {naming !== null && list[naming] && (
      <Sheet title="Name this team" onClose={() => setNaming(null)}>
        <TeamName was={list[naming].name} onDone={(name) => { net.send({ t: 'teamName', team: naming, name }); setNaming(null); }} />
      </Sheet>
    )}
  </>;
}

function TeamName({ was, onDone }: { was: string; onDone: (name: string) => void }) {
  const [name, setName] = useState(was);
  return (
    <form onSubmit={(e) => { e.preventDefault(); onDone(name); }}>
      <label className="field">
        <span>Leave it empty to go back to the colour</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={NAME_LENGTH} autoFocus autoComplete="off" autoCapitalize="words" enterKeyHint="done" onFocus={(e) => e.target.select()} />
      </label>
      <button className="slab go">Save</button>
    </form>
  );
}

/** With two teams there is only one to go to. With more, this asks. */
export function PickTeam({ state, player, onClose }: { state: StateMsg; player: PublicPlayer; onClose: () => void }) {
  const { game, you, players } = state;
  return (
    <Sheet title={player.id === you.id ? 'Pick your team' : `Move ${player.name} to`} onClose={onClose}>
      <div className="team-list">
        {game.teams?.list.map((t, i) => i !== player.team && (
          <button key={i} type="button" style={teamColour(i)} onClick={() => { net.send({ t: 'team', id: player.id, team: i }); onClose(); }}>
            <i className="bib" />{t.name}<small>{people(players.filter((p) => p.team === i).length)}</small>
          </button>
        ))}
      </div>
    </Sheet>
  );
}

const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

/** Points over all the rounds so far, and what comes next. */
export function TeamTable({ state, children }: { state: StateMsg; children: ReactNode }) {
  const { game, you, players } = state;
  const table = standings(state);
  const mine = players.find((p) => p.id === you.id)?.team;
  const next = game.teams!.list[game.teams!.next];
  const even = evenRounds(table);
  return (
    <section>
      <h2>Teams</h2>
      <ol className="table team-table">
        {table.map((t: Standing) => (
          <li key={t.id} className={t.id === mine ? 'mine' : ''} style={teamColour(t.id)}>
            <i className="bib" />
            <div className="who"><b>{t.name}</b><small>{t.hunts ? `Hunted ${times(t.hunts)}` : 'Yet to hunt'}</small></div>
            <span aria-label={`${t.points} points`}>{t.points}</span>
          </li>
        ))}
      </ol>
      <p className="aside">{even ? `Every team has hunted ${times(table[0].hunts)}, so that is a fair result. ` : `Next to hunt: ${next.name}. `}{children}</p>
    </section>
  );
}
