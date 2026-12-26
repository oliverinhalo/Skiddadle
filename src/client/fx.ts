import { Shell, hasShell, isIOS, native, store } from './platform';

/** [frequency, start, length, volume, glide-to] */
type Note = [number, number, number, number, number?];
interface Effect {
  type: OscillatorType;
  notes: Note[];
  /** Milliseconds on, off, on, and so on. */
  buzz: number[];
}

/** Phone speakers hardly play anything below 400 Hz, so whatever matters starts above it. */
const SOUNDS = {
  tap: { type: 'triangle', notes: [[660, 0, 0.05, 0.12]], buzz: [8] },
  ping: { type: 'sine', notes: [[1320, 0, 0.7, 0.42, 1180], [1320, 0.16, 0.6, 0.16, 1180]], buzz: [30, 60, 30] },
  caught: { type: 'square', notes: [[659, 0, 0.12, 0.16], [494, 0.13, 0.12, 0.16], [392, 0.26, 0.32, 0.18, 294]], buzz: [120, 50, 200] },
  gotcha: { type: 'square', notes: [[523, 0, 0.09, 0.11], [784, 0.09, 0.09, 0.11], [1047, 0.18, 0.32, 0.13]], buzz: [50, 40, 50, 40, 220] },
  alert: { type: 'sawtooth', notes: [[880, 0, 0.16, 0.32], [880, 0.22, 0.16, 0.32], [880, 0.44, 0.2, 0.32]], buzz: [200, 80, 200, 80, 200] },
  go: { type: 'triangle', notes: [[440, 0, 0.12, 0.25], [440, 0.18, 0.12, 0.25], [880, 0.36, 0.5, 0.3]], buzz: [60, 60, 60, 60, 250] },
  beat: { type: 'triangle', notes: [[620, 0, 0.13, 0.34, 90], [520, 0.18, 0.15, 0.27, 75]], buzz: [35, 90, 25] },
  // Someone is coming: one buzz when they are near, two when they are close, three when they are right here.
  near1: { type: 'triangle', notes: [[523, 0, 0.55, 0.62, 554]], buzz: [240] },
  near2: { type: 'triangle', notes: [[622, 0, 0.18, 0.44, 659], [622, 0.24, 0.24, 0.44, 659]], buzz: [150, 100, 150] },
  near3: { type: 'triangle', notes: [[784, 0, 0.12, 0.48, 831], [784, 0.16, 0.12, 0.48, 831], [784, 0.32, 0.24, 0.5, 988]], buzz: [100, 60, 100, 60, 180] },
  clear: { type: 'sine', notes: [[784, 0, 0.18, 0.13], [587, 0.16, 0.36, 0.13]], buzz: [25] },
  edge: { type: 'square', notes: [[466, 0, 0.09, 0.2], [466, 0.14, 0.09, 0.2]], buzz: [45, 80, 45] },
  win: { type: 'triangle', notes: [[523, 0, 0.14, 0.25], [659, 0.13, 0.14, 0.25], [784, 0.26, 0.14, 0.25], [1047, 0.39, 0.6, 0.3]], buzz: [50, 50, 50, 50, 300] },
  lose: { type: 'triangle', notes: [[587, 0, 0.2, 0.26], [494, 0.2, 0.2, 0.26], [392, 0.4, 0.6, 0.3]], buzz: [300] },
  drop: { type: 'triangle', notes: [[1175, 0, 0.12, 0.2], [988, 0.1, 0.12, 0.2], [1319, 0.2, 0.4, 0.24]], buzz: [40, 40, 90] },
  power: { type: 'sine', notes: [[440, 0, 0.28, 0.3, 1320]], buzz: [15, 30, 40] },
  slip: { type: 'sine', notes: [[990, 0, 0.5, 0.2, 247]], buzz: [20, 40, 20, 40, 20] },
  scan: { type: 'sine', notes: [[500, 0, 0.42, 0.24, 1500], [1500, 0.45, 0.4, 0.16, 1480]], buzz: [20, 30, 40, 30, 80] },
  tick: { type: 'square', notes: [[880, 0, 0.08, 0.3]], buzz: [18] },
  said: { type: 'sine', notes: [[784, 0, 0.08, 0.24], [1047, 0.09, 0.14, 0.24]], buzz: [35, 40, 35] },
  back: { type: 'triangle', notes: [[587, 0, 0.1, 0.2], [880, 0.1, 0.25, 0.22]], buzz: [30] },
  join: { type: 'sine', notes: [[440, 0, 0.09, 0.2, 660]], buzz: [14] },
  leave: { type: 'sine', notes: [[440, 0, 0.12, 0.16, 294]], buzz: [10] },
} satisfies Record<string, Effect>;
export type Sound = keyof typeof SOUNDS;

let ctx: AudioContext | null = null;
let out: AudioNode | null = null;
let on = store.get('sound', true);
let buzzing = store.get('buzz', true);

export const soundOn = () => on;
export function setSound(next: boolean) {
  on = next;
  store.set('sound', next);
}

/** iPhones do not let a web page buzz. */
export const canBuzz = native || 'vibrate' in navigator;
export const buzzOn = () => buzzing;
export function setBuzz(next: boolean) {
  buzzing = next;
  store.set('buzz', next);
  if (next) buzz(SOUNDS.near2.buzz);
}

/** The one way out for sound, for these effects and for the radio. A phone only likes to give a page one. */
export const speaker = () => ctx;

// Browsers only allow sound after a touch. Before anything else hears of it, because the touch may be on a talk button.
for (const type of ['pointerdown', 'click', 'keydown']) {
  window.addEventListener(type, () => {
    if (!ctx) {
      ctx = new AudioContext();
      // Evens out sounds that land together, so they can be loud enough to hear outdoors.
      const level = ctx.createDynamicsCompressor();
      const gain = ctx.createGain();
      gain.gain.value = 1.5;
      gain.connect(level).connect(ctx.destination);
      out = gain;
    }
    if (ctx.state !== 'running') void ctx.resume();
  }, { capture: true, passive: true });
}

// Every button answers a tap in the same way. Ones that are held say so for themselves.
window.addEventListener('click', (e) => {
  if (e.target instanceof Element && e.target.closest('button:not(.hold), a, [role=switch]')) play('tap');
}, { capture: true, passive: true });

function buzz(pattern: number[]) {
  if (!buzzing) return;
  if (!native) return void navigator.vibrate?.(pattern);
  if (hasShell && Math.max(...pattern) >= 40) return void Shell.buzz({ pattern }).catch(() => {});
  void import('@capacitor/haptics').then(({ Haptics, ImpactStyle }) => {
    let at = 0;
    pattern.forEach((ms, i) => {
      if (i % 2 === 0) {
        const style = ms < 20 ? ImpactStyle.Light : ms < 40 ? ImpactStyle.Medium : ImpactStyle.Heavy;
        // An iPhone buzzes for one fixed length, so there a pattern is a row of knocks.
        setTimeout(() => void (ms < 40 || isIOS ? Haptics.impact({ style }) : Haptics.vibrate({ duration: ms })).catch(() => {}), at);
      }
      at += ms;
    });
  }).catch(() => {});
}

/** One short buzz and no sound, for when a noise could give somebody away. */
export const nudge = () => buzz([60]);

/** `quiet` is softer, and does not buzz. */
export function play(name: Sound, { quiet = false }: { quiet?: boolean } = {}) {
  const effect: Effect = SOUNDS[name];
  if (!quiet) buzz(effect.buzz);
  if (!on || !ctx || !out || ctx.state !== 'running') return;
  for (const [freq, start, length, volume, to] of effect.notes) {
    const at = ctx.currentTime + start;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = effect.type;
    osc.frequency.setValueAtTime(freq, at);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, at + length);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(quiet ? volume / 2 : volume, at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    osc.connect(gain).connect(out);
    osc.start(at);
    osc.stop(at + length + 0.02);
  }
}

let noteId = 1;

/** In the apps, news still arrives with the phone in a pocket. */
export function notify(body: string) {
  if (!native || !document.hidden) return;
  void import('@capacitor/local-notifications').then(({ LocalNotifications }) =>
    LocalNotifications.schedule({ notifications: [{ id: noteId++, title: 'Skiddadle', body }] }),
  ).catch(() => {});
}
