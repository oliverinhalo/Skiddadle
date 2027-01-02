import '@fontsource-variable/archivo/wdth.css';
// Before the screens, so that each of them can change what it needs to.
import './ui/tokens.css';
import './ui/kit.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { keepAppUpToDate } from './appUpdate';
import { reportWhatBreaks } from './broke';
import { Safety } from './Safety';
import { net } from './net';
import { native } from './platform';
import { keepUpToDate } from './update';

try {
  // It got here. See index.html.
  sessionStorage.removeItem('skiddadle.tries');
} catch {}
reportWhatBreaks();
keepUpToDate();
keepAppUpToDate();
createRoot(document.getElementById('root')!).render(<Safety><App /></Safety>);

// Keeps what the phone was set to say in step with the games.
if (native) void import('./remind');

// The apps have a page of their own for this. Waits until the page is up, so as not to slow it down.
if (import.meta.env.PROD && !native && 'serviceWorker' in navigator) {
  // It wants to know before it shows a notification. See sw.js.
  navigator.serviceWorker.addEventListener('message', (e) => e.ports[0]?.postMessage(net.get().code));
  window.addEventListener('load', () => setTimeout(() => navigator.serviceWorker.register('/sw.js').catch(() => {}), 4000));
}
