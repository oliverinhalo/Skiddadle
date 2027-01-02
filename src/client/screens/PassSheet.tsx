import { useEffect, useState } from 'react';
import { NEEDS_PASS } from '../../shared/protocol';
import { awaited, refreshAccount, useAccount } from '../account';
import { net } from '../net';
import { AccountSheet } from './Account';

/** Everyone is here, and the server says that this game still takes a pass. Everything stays as it is while the host gets one. */
export function PassSheet() {
  const { account } = useAccount();
  // While the host read the email with the code, their phone may have thrown the page away.
  const [open, setOpen] = useState(() => !account && !!awaited()?.open && !!awaited()?.hosting);
  useEffect(() => net.onError((msg) => void (msg === NEEDS_PASS && setOpen(true))), []);
  useEffect(() => {
    if (!open) return;
    // In the apps, paying happens in another one.
    const back = () => void (document.hidden || refreshAccount().catch(() => {}));
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [open]);
  return open && <AccountSheet hosting ready="Back to your game" onClose={() => setOpen(false)} onReady={() => {
    setOpen(false);
    net.tellAccount();
  }} />;
}
