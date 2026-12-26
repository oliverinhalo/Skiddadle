import { native, store } from './platform';

type Sound = 'tap' | 'ping' | 'caught' | 'alert' | 'go' | 'beat' | 'win' | 'lose' | 'back' | 'drop' | 'said' | 'tick';

/** [frequency, start, length, volume, glide-to] */
type Note = [number, number, number, number, number?];

const SOUNDS: Record<Sound, { type: OscillatorType; notes: Note[]; buzz: number[] }> = {
  tap: { type: 'triangle', notes: [[660, 0, 0.05, 0.12]], buzz: [8] },
  ping: { type: 'sine', notes: [[1320, 0, 0.7, 0.3, 1180], [1320, 0.16, 0.6, 0.12, 1180]], buzz: [30, 60, 30] },
  caught: { type: 'square', notes: [[520, 0, 0.12, 0.12], [390, 0.13, 0.12, 0.12], [260, 0.26, 0.3, 0.14, 200]], buzz: [120, 50, 200] },
  alert: { type: 'sawtooth', notes: [[740, 0, 0.14, 0.14], [740, 0.22, 0.14, 0.14], [740, 0.44, 0.14, 0.14]], buzz: [200, 80, 200, 80, 200] },
  go: { type: 'triangle', notes: [[440, 0, 0.12, 0.25], [440, 0.18, 0.12, 0.25], [880, 0.36, 0.5, 0.3]], buzz: [60, 60, 60, 60, 250] },
  beat: { type: 'sine', notes: [[62, 0, 0.12, 0.6, 45], [55, 0.17, 0.14, 0.45, 40]], buzz: [35, 90, 25] },
  win: { type: 'triangle', notes: [[523, 0, 0.14, 0.25], [659, 0.13, 0.14, 0.25], [784, 0.26, 0.14, 0.25], [1047, 0.39, 0.6, 0.3]], buzz: [50, 50, 50, 50, 300] },
  lose: { type: 'triangle', notes: [[392, 0, 0.2, 0.22], [330, 0.2, 0.2, 0.22], [262, 0.4, 0.6, 0.24]], buzz: [300] },
  drop: { type: 'triangle', notes: [[1175, 0, 0.12, 0.2], [988, 0.1, 0.12, 0.2], [1319, 0.2, 0.4, 0.24]], buzz: [40, 40, 90] },
  tick: { type: 'square', notes: [[880, 0, 0.05, 0.1]], buzz: [18] },
  said: { type: 'sine', notes: [[784, 0, 0.08, 0.24], [1047, 0.09, 0.14, 0.24]], buzz: [35, 40, 35] },
  back: { type: 'triangle', notes: [[587, 0, 0.1, 0.2], [880, 0.1, 0.25, 0.22]], buzz: [30] },
};

let ctx: AudioContext | null = null;
let on = store.get('sound', true);

export const soundOn = () => on;
export function setSound(next: boolean) {
  on = next;
  store.set('sound', next);
  if (next) play('tap');
}

// Browsers only allow sound after a touch.
for (const type of ['pointerdown', 'keydown']) {
  window.addEventListener(type, () => {
    ctx ??= new AudioContext();
    if (ctx.state !== 'running') void ctx.resume();
  }, { passive: true });
}

export function play(name: Sound) {
  const { type, notes, buzz } = SOUNDS[name];
  if (native) {
    void import('@capacitor/haptics').then(({ Haptics, ImpactStyle }) =>
      buzz[0] < 40
        ? Haptics.impact({ style: buzz[0] < 20 ? ImpactStyle.Light : ImpactStyle.Medium })
        : Haptics.vibrate({ duration: Math.max(...buzz) }),
    ).catch(() => {});
  } else {
    navigator.vibrate?.(buzz);
  }
  if (!on || !ctx || ctx.state !== 'running') return;
  for (const [freq, start, length, volume, to] of notes) {
    const at = ctx.currentTime + start;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, at);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, at + length);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(volume, at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    osc.connect(gain).connect(ctx.destination);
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
