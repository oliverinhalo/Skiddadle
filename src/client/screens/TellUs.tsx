import { useState } from 'react';
import { LEGAL_LINKS, TELL_LENGTH } from '../../shared/vars';
import { request } from '../account';
import { native } from '../platform';
import { VERSION } from '../update';
import { Busy, Problem, Sheet, toast } from '../ui/kit';

/** For whoever something went wrong for, or who has an idea. It ends up in the admin panel. */
export function TellUs({ email, onClose }: { email: string; onClose: () => void }) {
  const [text, setText] = useState('');
  const [reply, setReply] = useState(email);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState('');
  const send = async () => {
    if (sending) return;
    setSending(true);
    setProblem('');
    try {
      await request('/api/tell', { method: 'POST', body: JSON.stringify({ text, reply, version: VERSION, app: native }) });
      toast('Sent. Thank you.');
      onClose();
    } catch (error) {
      setProblem((error as Error).message);
      setSending(false);
    }
  };
  return (
    <Sheet title="Tell us" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <label className="field"><span>What went wrong, or what would make it better?</span>
          <textarea rows={5} value={text} maxLength={TELL_LENGTH} required onChange={(e) => setText(e.target.value)} />
        </label>
        <label className="field"><span>Your email, if you want an answer</span>
          <input type="email" value={reply} maxLength={254} autoComplete="email" onChange={(e) => setReply(e.target.value)} />
        </label>
        {problem && <Problem>{problem}</Problem>}
        <p className="aside">The version and the kind of phone go with it, and nothing about your games. <a href={LEGAL_LINKS.privacy.href} target="_blank" rel="noopener noreferrer">Privacy</a></p>
        <button className="slab go" disabled={sending}>{sending ? <Busy>Sending</Busy> : 'Send'}</button>
      </form>
    </Sheet>
  );
}
