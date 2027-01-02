import { type FormEvent, useState } from 'react';
import { IDEAS, ideaOf, ideaRules } from '../../shared/ideas';
import type { Settings } from '../../shared/settings';
import { minutes } from '../ui/format';
import { IconButton, Problem, Sheet, undoable } from '../ui/kit';
import { GAME_NAME_LENGTH, MOST_GAMES, forgetGame, inShort, saveGame, yourGameOf, yourGames } from '../yourGames';

/** For a host who would rather pick a game than put one together, or who wants the one they put together again. */
export function Ideas({ s, set }: { s: Settings; set: (patch: Partial<Settings>) => void }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [yours, setYours] = useState(yourGames);
  const mine = yourGameOf(s);
  const idea = mine ? undefined : ideaOf(s);
  const pick = (name: string, rules: Partial<Settings>, on: boolean) => {
    set(rules);
    setOpen(false);
    // It may have been a lot of work to get the rules to where they were.
    if (!on) undoable(`${name} is set`, () => set(s));
  };
  const remove = (name: string) => {
    const undo = forgetGame(name);
    setYours(yourGames());
    undoable(`${name} is removed`, () => {
      undo();
      setYours(yourGames());
    });
  };
  return (
    <>
      <button type="button" className="text-button" onClick={() => setOpen(true)}>Game ideas</button>
      {open && (
        <Sheet title="Game ideas" onClose={() => setOpen(false)}>
          {yours.length > 0 && <section className="idea-group">
            <h3>Yours</h3>
            <ul className="modes ideas">
              {yours.map((it) => (
                <li key={it.name}>
                  <button type="button" aria-pressed={it.name === mine?.name} onClick={() => pick(it.name, it.settings, it.name === mine?.name)}>
                    <b>{it.name} <span>{minutes(it.settings.duration)}</span></b><small>{inShort(it.settings)}</small>
                  </button>
                  <IconButton icon="trash" label={`Remove ${it.name}`} onClick={() => remove(it.name)} />
                </li>
              ))}
            </ul>
          </section>}
          {!mine && !idea && <button type="button" className="button" onClick={() => setSaving(true)}>Save the rules you have now</button>}
          <section className="idea-group">
            {yours.length > 0 && <h3>Ideas</h3>}
            <div className="modes ideas">
              {IDEAS.map((it) => (
                <button key={it.name} type="button" aria-pressed={it === idea} onClick={() => pick(it.name, ideaRules(it), it === idea)}>
                  <b>{it.name} <span>{minutes(it.settings.duration!)}</span></b><small>{it.what}</small>
                </button>
              ))}
            </div>
          </section>
        </Sheet>
      )}
      {saving && <SaveRules s={s} taken={yours.map((it) => it.name)} onClose={() => setSaving(false)} onSaved={() => {
        setSaving(false);
        setYours(yourGames());
      }} />}
    </>
  );
}

function SaveRules({ s, taken, onClose, onSaved }: { s: Settings; taken: string[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [problem, setProblem] = useState('');
  const there = taken.find((it) => it.toLowerCase() === name.trim().toLowerCase());
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) setProblem('Give it a name.');
    else if (!there && taken.length >= MOST_GAMES) setProblem(`You have ${MOST_GAMES}, which is the most. Remove one first, or use its name to replace it.`);
    else if (saveGame(name, s)) onSaved();
    else setProblem('This phone has no room to save it.');
  };
  return (
    <Sheet title="Save these rules" onClose={onClose}>
      <form onSubmit={save}>
        <label className="field">
          <span>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={GAME_NAME_LENGTH} autoComplete="off" autoCapitalize="sentences" enterKeyHint="done" />
        </label>
        <p className="aside">{there ? `This replaces ${there}.` : 'Kept only on this phone, for the next time you host.'}</p>
        {problem && <Problem>{problem}</Problem>}
        <button className="slab go">Save</button>
      </form>
    </Sheet>
  );
}
