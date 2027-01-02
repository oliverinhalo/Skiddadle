import { type FormEvent, useState } from 'react';
import { SITE_NAME } from '../../shared/vars';
import { mistyped, request } from '../account';
import { Busy, Problem, QrCode, Slide } from '../ui/kit';

export type Step = 'open' | 'code' | 'setup';

/** What stands between an admin's password and the panel: the code from their authenticator app, which is set up here the first time. */
export function SecondStep({ step, onOpen }: { step: 'code' | 'setup'; onOpen: () => void }) {
  const [challenge, setChallenge] = useState('');
  const [app, setApp] = useState<{ secret: string; link: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [typo, setTypo] = useState(false);

  const ask = async <T,>(path: string, body: object): Promise<T | null> => {
    setProblem('');
    setBusy(true);
    try {
      return await request<T>(path, { method: 'POST', body: JSON.stringify(body) });
    } catch (error) {
      setProblem((error as Error).message);
      setTypo(mistyped(error));
      return null;
    } finally {
      setBusy(false);
      setCode('');
    }
  };
  const mail = async () => {
    const sent = await ask<{ challenge: string }>('/api/admin/step/email', {});
    if (sent) setChallenge(sent.challenge);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (step === 'code' || app) {
      if (await ask('/api/admin/step', { code })) onOpen();
    } else {
      setApp(await ask<{ secret: string; link: string }>('/api/admin/step/setup', { challenge, code }));
    }
  };

  return (
    <div className="admin second-step">
      <Slide at={app ? 2 : challenge ? 1 : 0}>
      {step === 'setup' && !challenge && <>
        <p>The admin panel needs more than your password: a code from an authenticator app on your phone. You set it up once.</p>
        <button type="button" className="slab go" disabled={busy} onClick={() => void mail()}>{busy ? <Busy>Sending</Busy> : 'Email me a code to begin'}</button>
      </>}
      {app && <>
        <p>Add {SITE_NAME} to an authenticator app, such as Google Authenticator or Passwords on iPhone. Scan this, or tap the link if the app is on this phone.</p>
        <QrCode text={app.link} label="QR code for your authenticator app" />
        <a className="text-button" href={app.link}>Open my authenticator app</a>
        <p className="aside">Or type this key: <code>{app.secret.match(/.{4}/g)!.join(' ')}</code></p>
      </>}
      {(step === 'code' || challenge) && <form onSubmit={submit}>
        {!app && step === 'setup' && <p className="aside">We sent a code to your email.</p>}
        <label className="field"><span>{step === 'setup' && !app ? 'Email code' : 'Code from your authenticator app'}</span>
          <input key={app ? 'app' : 'mail'} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" autoFocus required />
        </label>
        <button className="slab go" disabled={busy || code.length !== 6}>{step === 'setup' && !app ? 'Continue' : 'Open the admin panel'}</button>
        {step === 'code' && <p className="aside">It stays open for 12 hours. Lost your phone? In Cloudflare, give this Worker a variable ADMIN_RESET with any new word, then set up a new app here.</p>}
      </form>}
      </Slide>
      {problem && <Problem of={typo && '.field input'}>{problem}</Problem>}
    </div>
  );
}
