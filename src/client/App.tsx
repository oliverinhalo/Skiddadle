import { Suspense, lazy, useEffect } from 'react';
import { cleanCode, isCode } from '../shared/protocol';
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
    window.addEventListener('popstate', go);
    const idle = setTimeout(loadGame, 1500);
    const offError = net.onError((msg) => toast(msg, 'warn'));
    let offLink = () => {};
    if (native) {
      void import('@capacitor/app').then(async ({ App: Shell }) => {
        const open = await Shell.addListener('appUrlOpen', ({ url }) => {
          net.visit(codeIn(new URL(url).pathname.slice(1)));
        });
        // Android's back gesture should not drop anyone out of a running game.
        const back = await Shell.addListener('backButton', () => {
          if (!net.get().code) void Shell.minimizeApp();
          else if (!net.get().state) net.visit(null);
          else void Shell.minimizeApp();
        });
        offLink = () => {
          void open.remove();
          void back.remove();
        };
      });
    }
    return () => {
      window.removeEventListener('popstate', go);
      clearTimeout(idle);
      offError();
      offLink();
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
