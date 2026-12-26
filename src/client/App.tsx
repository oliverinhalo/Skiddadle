import { Suspense, lazy, useEffect } from 'react';
import { cleanCode, isCode } from '../shared/protocol';
import { goBack } from './back';
import { locator } from './location';
import { net, useNet } from './net';
import { native } from './platform';
import { Home } from './screens/Home';
import { Toasts, toast } from './ui/kit';

// The map is most of the download, so the first screen does not wait for it.
const loadGame = () => import('./screens/Game');
const Game = lazy(loadGame);

const codeIn = (path: string) => {
  const code = cleanCode(path);
  return isCode(code) ? code : null;
};

export function App() {
  const { state } = useNet();

  useEffect(() => {
    const go = () => net.visit(codeIn(location.pathname.slice(1)));
    go();
    // In a browser, going back means the same as in the app. It has left the address already, so put that back.
    const popped = () => {
      if (!net.get().state || !goBack()) return go();
      const { code } = net.get();
      if (code) history.pushState(null, '', `/${code}`);
    };
    window.addEventListener('popstate', popped);
    const idle = setTimeout(loadGame, 1500);
    const offError = net.onError((msg) => toast(msg, 'warn'));
    let offBack = () => {};
    if (native) {
      void import('@capacitor/app').then(async ({ App: Shell }) => {
        // A join link tapped in a chat, with the app installed.
        const open = await Shell.addListener('appUrlOpen', ({ url }) => {
          const code = codeIn(new URL(url).pathname.slice(1));
          if (code) net.visit(code);
        });
        // Close what is open, then go up a page. Only the first screen leads out of the app.
        const back = await Shell.addListener('backButton', () => {
          if (goBack()) return;
          if (net.get().code) net.visit(null);
          else void Shell.minimizeApp();
        });
        offBack = () => {
          void open.remove();
          void back.remove();
        };
      });
    }
    return () => {
      window.removeEventListener('popstate', popped);
      clearTimeout(idle);
      offError();
      offBack();
    };
  }, []);

  useEffect(() => {
    if (!state) locator.stop();
  }, [!state]);

  return (
    <>
      {state ? (
        <Suspense fallback={<div className="loading">Loading the map</div>}>
          <Game key={state.game.code} state={state} />
        </Suspense>
      ) : (
        <Home />
      )}
      <Toasts />
    </>
  );
}
