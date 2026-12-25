import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/archivo/wdth-italic.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { store } from './platform';
import './styles.css';

// A new version was deployed while this page was open, so its old files are gone.
window.addEventListener('vite:preloadError', (e) => {
  if (store.get('reloadedAt', 0) > Date.now() - 60_000) return;
  store.set('reloadedAt', Date.now());
  e.preventDefault();
  location.reload();
});

createRoot(document.getElementById('root')!).render(<App />);
