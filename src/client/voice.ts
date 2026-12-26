import { Shell, native, shellCan, store } from './platform';

/**
 * Reads the hunt out loud, for playing with the phone in a pocket. Off until someone asks for it,
 * because a phone that talks gives away a hiding place.
 */
let on = store.get('voice', false);
/** A web page inside the Android app has no voice of its own, so the app lends it one. */
export const canSpeak = shellCan('speak') || (typeof speechSynthesis !== 'undefined' && !(native && /Android/.test(navigator.userAgent)));
export const voiceOn = () => on && canSpeak;

export function setVoice(next: boolean) {
  on = next;
  store.set('voice', next);
  if (next) speak('Voice on', true);
  else hush();
}

function hush() {
  if (shellCan('speak')) void Shell.speak({ text: '', now: true }).catch(() => {});
  else speechSynthesis.cancel();
}

let under = false;
/** While someone talks on the radio, this voice keeps down: only what cannot wait is said, and quietly. */
export const speakUnder = (someone: boolean) => void (under = someone);

/** `now` cuts off whatever is being said. Anything else waits, but never behind more than one line. */
export function speak(text: string | null, now = false) {
  if (!text || !voiceOn() || (under && !now)) return;
  if (shellCan('speak')) return void Shell.speak({ text, now }).catch(() => {});
  if (now) speechSynthesis.cancel();
  else if (speechSynthesis.pending) return;
  const line = new SpeechSynthesisUtterance(text);
  line.lang = 'en-GB';
  line.rate = 1.08;
  if (under) line.volume = 0.5;
  speechSynthesis.speak(line);
}

// iPhones stay silent until something has been said during a touch, so say nothing, once.
if (canSpeak && !shellCan('speak')) {
  window.addEventListener('pointerdown', () => {
    if (!on) return;
    const nothing = new SpeechSynthesisUtterance(' ');
    nothing.volume = 0;
    speechSynthesis.speak(nothing);
  }, { once: true, passive: true });
}
