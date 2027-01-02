import { useState } from 'react';
import { IDEAS, ideaOf, ideaRules } from '../../shared/ideas';
import type { Settings } from '../../shared/settings';
import { minutes } from '../ui/format';
import { Sheet, undoable } from '../ui/kit';

/** For a host who would rather pick a game than put one together. */
export function Ideas({ s, set }: { s: Settings; set: (patch: Partial<Settings>) => void }) {
  const [open, setOpen] = useState(false);
  const on = ideaOf(s);
  return (
    <>
      <button type="button" className="text-button more" onClick={() => setOpen(true)}>Game ideas</button>
      {open && (
        <Sheet title="Game ideas" onClose={() => setOpen(false)}>
          <div className="modes ideas">
            {IDEAS.map((it) => (
              <button key={it.name} type="button" aria-pressed={it === on} onClick={() => {
                set(ideaRules(it));
                setOpen(false);
                // It may have been a lot of work to get the rules to where they were.
                if (it !== on) undoable(`${it.name} is set`, () => set(s));
              }}>
                <b>{it.name} <span>{minutes(it.settings.duration!)}</span></b><small>{it.what}</small>
              </button>
            ))}
          </div>
        </Sheet>
      )}
    </>
  );
}
