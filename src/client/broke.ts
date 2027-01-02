import { SERVER, native } from './platform';
import { VERSION } from './update';

/** Enough to find the place in the code. */
const FRAMES = 4;
/** One thing that goes wrong over and over, or that breaks the rest, is not news any more. */
const MOST = 3;

/** An error in few words and where it was, or null if it is not one of ours, such as from something added to the browser. */
export function describe(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const frames = [...(error.stack ?? '').matchAll(/\/assets\/([\w.-]+\.js):(\d+):(\d+)/g)].slice(0, FRAMES).map(([, file, line, column]) => `${file}:${line}:${column}`);
  if (!frames.length) return null;
  // An address can hold the code of a game, and a long number can be a place.
  const message = error.message.replace(/\b[a-z]+:\/\/\S+/gi, '(address)').replace(/-?\d+\.\d{3,}/g, '(number)').replace(/\s+/g, ' ').slice(0, 200);
  return `${error.name}: ${message}\n${frames.join('\n')}`;
}

const said = new Set<string>();

/** Lets whoever runs the site know that something broke here. Who it was, in which game and where does not go with it. */
export function report(error: unknown) {
  const what = describe(error);
  if (!what || said.has(what) || said.size >= MOST) return;
  said.add(what);
  // The page may be about to load again.
  void fetch(`${SERVER}/api/broke`, { method: 'POST', keepalive: true, credentials: 'omit', body: JSON.stringify({ what, version: VERSION, app: native }) }).catch(() => {});
}

export function reportWhatBreaks() {
  addEventListener('error', (e) => report(e.error));
  addEventListener('unhandledrejection', (e) => report(e.reason));
}
