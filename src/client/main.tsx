import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/archivo/wdth-italic.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { keepUpToDate } from './update';
import './styles.css';

keepUpToDate();
createRoot(document.getElementById('root')!).render(<App />);
