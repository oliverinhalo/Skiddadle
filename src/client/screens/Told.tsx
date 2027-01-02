import { useState } from 'react';
import { request } from '../account';
import { toast, undoable } from '../ui/kit';

export interface Message { id: number; text: string; reply: string; about: string; createdAt: number }

/** What players wrote, for whoever runs the site. */
export function Told({ messages }: { messages: Message[] }) {
  const [done, setDone] = useState<number[]>([]);
  const left = messages.filter((it) => !done.includes(it.id));
  const mark = async (id: number, is: boolean) => {
    const put = (is: boolean) => setDone((all) => (is ? [...all, id] : all.filter((it) => it !== id)));
    put(is);
    try {
      await request('/api/admin/told', { method: 'POST', body: JSON.stringify({ id, done: is }) });
      if (is) undoable('Marked as done', () => void mark(id, false));
    } catch (error) {
      put(!is);
      toast((error as Error).message);
    }
  };
  return (
    <section>
      <h3>What people wrote</h3>
      <ol className="account-list told">
        {left.map((it) => (
          <li key={it.id}>
            <span className="who"><span className="wrote">{it.text}</span><small>{new Date(it.createdAt).toLocaleDateString()}, {it.about}</small>
              {it.reply && <a href={`mailto:${it.reply}`}>{it.reply}</a>}</span>
            <button type="button" className="text-button" onClick={() => void mark(it.id, true)}>Done</button>
          </li>
        ))}
        {!left.length && <li className="aside">Nothing to read.</li>}
      </ol>
    </section>
  );
}
