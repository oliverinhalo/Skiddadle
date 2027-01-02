import { useState } from 'react';

export interface Deed { id: number; who: string; what: string; about: string; createdAt: number }

const FIRST = 5;

/** Who changed what, for sites with more than one admin. */
export function Did({ log }: { log: Deed[] }) {
  const [all, setAll] = useState(false);
  return (
    <section>
      <h3>What admins did</h3>
      <ol className="account-list did">
        {(all ? log : log.slice(0, FIRST)).map((it) => (
          <li key={it.id}><span className="who"><b>{it.what}</b>
            {it.about && <small>Account: {it.about}</small>}
            <small>{it.who}, {new Date(it.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</small></span></li>
        ))}
      </ol>
      {log.length > FIRST && !all && <button type="button" className="button" onClick={() => setAll(true)}>Show older</button>}
    </section>
  );
}
