import { useEffect, useLayoutEffect, useState } from 'react';
import { NEEDS_PASS, cleanCode, isCode } from '../shared/protocol';
import { loadAnalytics } from './analytics';
import { goBack, holdPlace, leanBack, watchSteps } from './back';
import { locator } from './location';
import { canDraw } from './map/can';
import { net, useNet } from './net';
import { Shell as Own, appCan, isIOS, native } from './platform';
import { Home } from './screens/Home';
import { NoMap } from './screens/NoMap';
import { play } from './screens/Where';
import { CookieConsent } from './ui/cookieConsent';
import { Loading, Toasts, tellProblem } from './ui/kit';
import { part } from './update';

// The map is most of the download, so the first screen does not wait for it. Not with lazy() from React, which shows that
// it loads for a third of a second even when it has been there for minutes.
let Game: typeof import('./screens/Game').default | undefined;
let loading: Promise<void> | undefined;
const loadGame = () => (loading ??= part(() => import('./screens/Game'))().then((it) => void (Game = it.default)));

const codeIn = (path: string) => {
  const code = cleanCode(path);
  return isCode(code) ? code : null;
};

/** In the shape of what is on its way: a map, with a card on it. */
const LoadingGame = ({ label }: { label: string }) => (
  <div className="loading-game"><div><Loading label={label} rows={6} /></div></div>
);

/** The gesture that goes back shows where it leads, in apps and phones that can. Everywhere else there is only the button. */
async function followFinger(Shell: typeof import('@capacitor/app').App, up: () => void): Promise<() => void> {
  if (!appCan('toggleEdgeGestureHandler') || !(isIOS || (await Own.about().catch(() => null))?.back)) return () => {};
  let since = 0;
  const gesture = await Shell.addListener('edgeGesture', ({ phase, progress = 0, swipeEdge }) => {
    // On an iPhone only the left edge goes back.
    if (isIOS && swipeEdge === 'right') return;
    if (phase === 'start') since = Date.now();
    // Android knows whether it was meant. An iPhone only says that the finger is up, so that takes a third of the way, or a flick.
    const meant = phase === 'commit' && (!isIOS || progress > 0.33 || (progress > 0.08 && Date.now() - since < 250));
    if (meant) up();
    else leanBack(phase === 'cancel' || phase === 'commit' ? null : progress);
  });
  // With nothing to go back from, Android shows the screen behind the app, and leaves it by itself.
  if (!isIOS) await Shell.toggleBackButtonHandler({ enabled: false });
  let open = false;
  let was: boolean | null = null;
  const set = () => {
    // On an iPhone nobody expects the edge of the map to lead out of the game.
    const on = open || (!isIOS && !!net.get().code);
    if (on !== was) void Shell.toggleEdgeGestureHandler({ enabled: (was = on) });
  };
  const offNet = net.subscribe(set);
  const offSteps = watchSteps((any) => {
    open = any;
    set();
  });
  // Whatever page comes next starts as this one did, also the one that says there is no connection.
  const gone = () => {
    void Shell.toggleEdgeGestureHandler({ enabled: false });
    if (!isIOS) void Shell.toggleBackButtonHandler({ enabled: true });
  };
  window.addEventListener('pagehide', gone);
  return () => {
    window.removeEventListener('pagehide', gone);
    gone();
    offNet();
    offSteps();
    void gesture.remove();
  };
}

export function App() {
  const { state } = useNet();
  const settings = state?.game.settings;
  // In a house nobody needs a map, so there is no need to ask.
  const blind = !!settings && !settings.indoors && !canDraw();
  const inside = blind && state!.you.host && state!.game.phase === 'lobby' && !state!.game.practice;
  useEffect(() => {
    if (inside) play(settings!, true);
  }, [inside]);

  useEffect(() => {
    const go = () => net.visit(codeIn(location.pathname.slice(1)));
    go();
    // In a browser, going back means the same as in the app. It has left the address already, so put that back.
    const popped = () => {
      const { code } = net.get();
      if (goBack()) return holdPlace(code ? `/${code}` : '/');
      // Only the place that was held is gone, and nobody would see that. They want to go further back.
      if (codeIn(location.pathname.slice(1)) === code && !history.state?.held) return history.back();
      go();
    };
    window.addEventListener('popstate', popped);
    // A dialog closes itself. Anything else that can be gone back from does so here, but Escape never leaves a game.
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]') && goBack();
    window.addEventListener('keydown', escape);
    // Whoever follows a link to a game is about to need it.
    const idle = setTimeout(() => void loadGame(), net.get().code ? 0 : 1500);
    const offError = net.onError((msg) => void (msg === NEEDS_PASS || tellProblem(msg)));
    let offBack = () => {};
    if (native) {
      void part(() => import('@capacitor/app'))().then(async ({ App: Shell }) => {
        // A join link tapped in a chat, with the app installed.
        const open = await Shell.addListener('appUrlOpen', ({ url }) => {
          const code = codeIn(new URL(url).pathname.slice(1));
          if (code) net.visit(code);
        });
        // Close what is open, then go up a page. Only the first screen leads out of the app.
        const up = () => {
          if (goBack()) return;
          if (net.get().code) net.visit(null);
          else void Shell.minimizeApp();
        };
        const back = await Shell.addListener('backButton', up);
        const offFinger = await followFinger(Shell, up);
        offBack = () => {
          offFinger();
          void open.remove();
          void back.remove();
        };
      });
    }
    return () => {
      window.removeEventListener('popstate', popped);
      window.removeEventListener('keydown', escape);
      clearTimeout(idle);
      offError();
      offBack();
    };
  }, []);

  const [, setLoaded] = useState(!!Game);
  useEffect(() => {
    if (!state) locator.stop();
    else if (!Game) void loadGame().then(() => setLoaded(true));
  }, [!state]);
  // The card of a game comes up like any other. Not with a view transition from the browser: that puts a picture in the place
  // of the card, and whatever is tapped meanwhile is lost.
  useLayoutEffect(() => {
    if (!state) return;
    const { classList } = document.documentElement;
    classList.add('enters');
    const over = setTimeout(() => classList.remove('enters'), 600);
    return () => {
      clearTimeout(over);
      classList.remove('enters');
    };
  }, [!state]);

  return (
    <>
      {/* Not over a game, where it would be in the way. */}
      <CookieConsent onAccept={loadAnalytics} later={!!state} />
      {inside ? <LoadingGame label="Loading the game" /> : blind ? <main className="broken"><NoMap onLeave={() => net.leave()} /></main> : !state ? <Home />
        : Game ? <Game key={state.game.code} state={state} /> : <LoadingGame label={settings?.indoors ? 'Loading the game' : 'Loading the map'} />}
      <Toasts />
    </>
  );
}
