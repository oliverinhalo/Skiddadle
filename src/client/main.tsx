import '@fontsource-variable/archivo/wdth.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { keepAppUpToDate } from './appUpdate';
import { Safety } from './Safety';
import { keepUpToDate } from './update';
import './styles.css';

keepUpToDate();
keepAppUpToDate();
createRoot(document.getElementById('root')!).render(<Safety><App /></Safety>);
