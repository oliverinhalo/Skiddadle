import { useEffect, useSyncExternalStore } from 'react';
import { type Reading, Steady, headingOf, wrap } from './heading';
import { isIOS } from './platform';

/** `ask` is an iPhone that wants a tap first. `none` is a phone without a compass. */
export type CompassState = 'off' | 'waiting' | 'ask' | 'on' | 'none' | 'blocked';

interface Snapshot {
  state: CompassState;
  /** The phone itself says it is unsure. */
  poor: boolean;
}

type Orientation = DeviceOrientationEvent & { webkitCompassHeading?: number; webkitCompassAccuracy?: number };
const Sensor = (typeof DeviceOrientationEvent === 'undefined' ? undefined : DeviceOrientationEvent) as
  | (typeof DeviceOrientationEvent & { requestPermission?: () => Promise<string> })
  | undefined;
/** iPhones have one event with the compass inside it. Everyone else has a separate one that knows north. */
const EVENT = 'ondeviceorientationabsolute' in globalThis ? 'deviceorientationabsolute' : 'deviceorientation';
/** Without a word by then, there is no compass. */
const PATIENCE = 2500;
/** An iPhone this many degrees out is not worth following. */
const UNSURE = 30;

/**
 * The phone's own compass. It listens only while something on the screen turns with it, because it wakes the
 * page sixty times a second, and says something only when the phone has really turned.
 */
class Compass {
  private snap: Snapshot = { state: 'off', poor: false };
  private subs = new Set<() => void>();
  private turns = new Set<(way: number) => void>();
  private users = 0;
  private steady = new Steady();
  private patience = 0;
  private allowed = !Sensor?.requestPermission;
  /** Degrees from north, or null when it cannot be trusted. */
  way: number | null = null;
  private held = false;

  get = () => this.snap;
  subscribe = (fn: () => void) => {
    this.subs.add(fn);
    return () => void this.subs.delete(fn);
  };
  /** Called each time the phone has turned. Not for React: this can be sixty times a second. */
  onTurn(fn: (way: number) => void) {
    this.turns.add(fn);
    return () => void this.turns.delete(fn);
  }

  private update(state: CompassState, poor = false) {
    if (state === this.snap.state && poor === this.snap.poor) return;
    this.snap = { state, poor };
    this.subs.forEach((fn) => fn());
  }

  /** Runs until the function it returns is called. Start it from a tap if you can, or an iPhone will want one. */
  use(): () => void {
    if (this.users++ === 0) {
      document.addEventListener('visibilitychange', this.turnOnOrOff);
      this.turnOnOrOff();
    }
    let done = false;
    return () => {
      if (done) return;
      done = true;
      if (--this.users > 0) return;
      document.removeEventListener('visibilitychange', this.turnOnOrOff);
      this.quiet();
      this.update('off');
    };
  }

  private turnOnOrOff = () => {
    this.quiet();
    if (document.visibilityState === 'visible') void this.listen();
  };

  private quiet() {
    clearTimeout(this.patience);
    window.removeEventListener(EVENT, this.feel);
    this.way = null;
    this.steady = new Steady();
  }

  private async listen() {
    if (!Sensor || !window.isSecureContext) return this.update('none');
    if (!this.allowed && !(await this.ask())) return;
    if (!this.users || document.visibilityState !== 'visible') return;
    clearTimeout(this.patience);
    this.patience = window.setTimeout(() => this.update('none'), PATIENCE);
    if (this.snap.state !== 'on') this.update('waiting');
    window.addEventListener(EVENT, this.feel);
  }

  /** iPhones put this to the player, but only after a tap. Other phones answer for themselves. */
  private async ask(): Promise<boolean> {
    try {
      this.allowed = (await Sensor!.requestPermission!()) === 'granted';
      if (!this.allowed) this.update('blocked');
    } catch {
      this.update('ask');
    }
    return this.allowed;
  }

  /** For the button that is shown while the state is `ask`. */
  allow() {
    void this.listen();
  }

  private feel = (event: Event) => {
    const e = event as Orientation;
    const read = this.read(e);
    if (read === undefined) return;
    clearTimeout(this.patience);
    const poor = e.webkitCompassAccuracy !== undefined && (e.webkitCompassAccuracy < 0 || e.webkitCompassAccuracy > UNSURE);
    this.update('on', poor);
    // Face down for a moment: keep what was last known.
    this.held = !!read?.held;
    if (!read) return;
    const way = this.steady.step(read.way, performance.now());
    if (way === null) return;
    this.way = way;
    this.turns.forEach((fn) => fn(way));
  };

  private read(e: Orientation): Reading | null | undefined {
    const turned = screen.orientation?.angle ?? 0;
    const lie = headingOf(e.alpha ?? 0, e.beta ?? 0, e.gamma ?? 0, turned);
    if (typeof e.webkitCompassHeading === 'number') {
      // Already put right for tilt, but always about the top of the phone.
      return { way: wrap(e.webkitCompassHeading + turned), held: !!lie?.held };
    }
    return e.absolute && e.alpha !== null ? lie : undefined;
  }

  /** Good enough to say "behind you" by. */
  get trusted() {
    return this.snap.state === 'on' && !this.snap.poor && this.held ? this.way : null;
  }

  /** A quick look, for something about to be said: listens for a moment and stops again. */
  async glance(): Promise<number | null> {
    if (!Sensor || this.snap.state === 'none' || (!this.allowed && isIOS)) return null;
    if (this.snap.state === 'on') return this.trusted;
    const stop = this.use();
    await new Promise((done) => setTimeout(done, 300));
    const way = this.trusted;
    stop();
    return way;
  }
}

export const compass = new Compass();
/** Keeps the compass running while `on`, and says how it is getting on. */
export function useCompass(on: boolean): Snapshot {
  useEffect(() => (on ? compass.use() : undefined), [on]);
  return useSyncExternalStore(compass.subscribe, compass.get);
}
