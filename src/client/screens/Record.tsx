import { useState } from 'react';
import { clearTally, inFull, inShort, readTally } from '../record';
import { Icon } from '../ui/icons';
import { Sheet, toast } from '../ui/kit';
import './record.css';

/** One quiet line on the first screen, for people who have finished a game. */
export function YourRecord() {
  const [tally, setTally] = useState(readTally);
  const [open, setOpen] = useState(false);
  const [sure, setSure] = useState(false);
  if (!tally.games) return null;
  const close = () => {
    setOpen(false);
    setSure(false);
  };
  const clear = () => {
    clearTally();
    close();
    setTally(readTally());
    toast('Your record is cleared');
  };
  return <>
    <button type="button" className="record-line" onClick={() => setOpen(true)}>
      <span><span className="unseen">Your record: </span>{inShort(tally)}</span>
      <Icon name="chevron" size={20} turn={-90} />
    </button>
    {open && (
      <Sheet title="Your record" onClose={close}>
        <dl className="record">
          {inFull(tally).map(([what, much]) => <div key={what}><dt>{what}</dt><dd>{much}</dd></div>)}
        </dl>
        <p className="aside" role="status">{sure ? 'Clear it for good? You cannot get it back.' : 'Kept only on this phone.'}</p>
        <div className="menu-tools record-end">
          {sure && <button type="button" className="button" onClick={() => setSure(false)}>Keep it</button>}
          <button type="button" className={`button ${sure ? 'danger' : ''}`} onClick={() => (sure ? clear() : setSure(true))}>
            {sure ? 'Yes, clear it' : 'Clear your record'}
          </button>
        </div>
      </Sheet>
    )}
  </>;
}
