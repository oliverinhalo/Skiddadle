import '@fontsource-variable/archivo/wdth.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { keepAppUpToDate } from './appUpdate';
import { Safety } from './Safety';
import { native } from './platform';
import { keepUpToDate } from './update';
import './styles.css';

keepUpToDate();
keepAppUpToDate();
createRoot(document.getElementById('root')!).render(<Safety><App /></Safety>);

// The apps have a page of their own for this. Waits until the page is up, so as not to slow it down.
if (import.meta.env.PROD && !native && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => setTimeout(() => navigator.serviceWorker.register('/sw.js').catch(() => {}), 4000));
}
