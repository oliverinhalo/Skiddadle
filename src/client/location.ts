import { CapacitorHttp, registerPlugin } from '@capacitor/core';
import type { BackgroundGeolocationPlugin } from '@capacitor-community/background-geolocation';
import { useSyncExternalStore } from 'react';
import { type LatLng, bearing, distance, offset } from '../shared/geo';
import type { Gps } from '../shared/protocol';
import { net } from './net';
import { SERVER, native } from './platform';
import { Stillness } from './still';

const Background = registerPlugin<BackgroundGeolocationPlugin>('BackgroundGeolocation');

export interface Me extends LatLng {
  acc: number;
  /** Direction of travel in degrees, once moving. */
  heading: number | null;
  at: number;
}

interface Snapshot {
  gps: Gps | 'asking';
  me: Me | null;
}

const SEND_EVERY = 2000;
/** Each of these is a request of its own, and there are only so many of those in a day. */
const DETOUR_EVERY = 5000;
/** Standing still, there is nothing new to say, only that we are still here. */
const STILL_EVERY = 5000;
/** Standing still can silence the GPS, so repeat the last fix to show we are still here. */
const REPEAT_EVERY = 15_000;
const WALK_SPEED = 4;

/**
 * Where this device is. Positions only leave it while `sharing` is on, which the
 * app sets for the length of a game and no longer.
 */
class Locator {
  private snap: Snapshot = { gps: 'none', me: null };
  private subs = new Set<() => void>();
  private stopWatch: (() => void) | null = null;
  private sharing = false;
  private sentAt = 0;
  private detourAt = 0;
  private later = 0;
  private walkTo: LatLng | null = null;
  private walker = 0;
  private stillness = new Stillness();

  constructor() {
    setInterval(() => {
      if (this.sharing && this.snap.me && Date.now() - this.sentAt > REPEAT_EVERY) this.push(true);
    }, 5000);
    // Back after losing signal: say where we are now, not at the next fix.
    let { link } = net.get();
    net.subscribe(() => {
      const before = link;
      link = net.get().link;
      if (link === 'open' && before === 'lost') this.push(true);
    });
  }

  get = () => this.snap;
  subscribe = (fn: () => void) => {
    this.subs.add(fn);
    return () => void this.subs.delete(fn);
  };

  private update(patch: Partial<Snapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.subs.forEach((fn) => fn());
  }

  /** Resumes quietly when permission was already given; never prompts on its own. */
  async resume() {
    if (this.stopWatch || native) return;
    try {
      const p = await navigator.permissions.query({ name: 'geolocation' });
      if (p.state === 'granted') void this.start();
    } catch {
      // Older Safari cannot say. The button is still there.
    }
  }

  async start(): Promise<void> {
    if (this.stopWatch || this.snap.gps === 'asking') return;
    this.update({ gps: 'asking' });
    if (native) return this.startNative();
    if (!('geolocation' in navigator)) return this.update({ gps: 'denied' });
    const id = navigator.geolocation.watchPosition(
      (p) => this.fix(p.coords.latitude, p.coords.longitude, p.coords.accuracy, p.coords.heading),
      (e) => {
        if (e.code === e.PERMISSION_DENIED) {
          this.stop();
          this.update({ gps: 'denied' });
        } else if (!this.snap.me) {
          this.update({ gps: 'asking' });
        }
      },
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 20_000 },
    );
    this.stopWatch = () => navigator.geolocation.clearWatch(id);
  }

  private async startNative() {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    await LocalNotifications.requestPermissions().catch(() => {});
    try {
      const id = await Background.addWatcher(
        {
          backgroundTitle: 'Skiddadle',
          // It is up in the lobby too, where nobody is told yet.
          backgroundMessage: 'Your location is only shared while you play.',
          requestPermissions: true,
          stale: false,
          distanceFilter: 0,
        },
        (p, error) => {
          if (error) {
            this.stop();
            this.update({ gps: 'denied' });
          } else if (p) {
            this.fix(p.latitude, p.longitude, p.accuracy, p.bearing);
          }
        },
      );
      this.stopWatch = () => void Background.removeWatcher({ id });
    } catch {
      this.update({ gps: 'denied' });
    }
  }

  openSettings() {
    if (native) void Background.openSettings();
  }

  stop() {
    this.stopWatch?.();
    this.stopWatch = null;
    this.endWalk();
    this.stillness = new Stillness();
    this.update({ gps: 'none', me: null });
  }

  private fix(lat: number, lng: number, acc: number, heading: number | null) {
    const last = this.snap.me;
    const next = { lat, lng };
    if (this.stillness.still(next, acc, Date.now()) && last && this.snap.gps === 'ok') {
      if (Date.now() - this.sentAt >= STILL_EVERY) this.push(true);
      return;
    }
    let h = heading !== null && Number.isFinite(heading) ? heading : (last?.heading ?? null);
    if (heading === null && last && distance(last, next) > 4) h = bearing(last, next);
    this.update({ gps: 'ok', me: { lat, lng, acc, heading: h, at: Date.now() } });
    this.push();
  }

  share(on: boolean) {
    if (this.sharing === on) return;
    this.sharing = on;
    if (on) this.push(true);
  }

  private push(force = false) {
    const { me } = this.snap;
    if (!this.sharing || !me) return;
    const now = Date.now();
    clearTimeout(this.later);
    const wait = this.sentAt + SEND_EVERY - now;
    if (!force && wait > 0) {
      // Too soon, but it must still go: if you stop here, no newer fix may follow.
      this.later = window.setTimeout(() => this.push(), wait);
      return;
    }
    const loc = { lat: me.lat, lng: me.lng, acc: me.acc };
    const hidden = native && document.hidden;
    if (hidden) net.beat();
    const sent = net.send({ t: 'loc', ...loc });
    if (sent || native) this.sentAt = now;
    // Backgrounded Android can freeze the page's own networking. Then go through the system's.
    if (native && (!sent || (hidden && !net.lively)) && now - this.detourAt >= DETOUR_EVERY) {
      this.detourAt = now;
      const { code } = net.get();
      const token = code && net.token(code);
      if (token) {
        void CapacitorHttp.post({
          url: `${SERVER}/api/games/${code}/loc`,
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          data: loc,
        }).catch(() => {});
      }
    }
  }

  // ---- practice games: tap the map to walk ---------------------------------------

  beginWalk(at: LatLng) {
    this.stopWatch?.();
    this.stopWatch = null;
    clearInterval(this.walker);
    this.walkTo = null;
    this.update({ gps: 'ok', me: { ...at, acc: 4, heading: null, at: Date.now() } });
    // The map glides between steps, so a few a second look the same as many.
    const step = 0.25;
    this.walker = window.setInterval(() => {
      const { me } = this.snap;
      if (!me || !this.walkTo) return;
      const left = distance(me, this.walkTo);
      const heading = bearing(me, this.walkTo);
      const next = left < WALK_SPEED * step ? this.walkTo : offset(me, WALK_SPEED * step, heading);
      if (next === this.walkTo) this.walkTo = null;
      this.update({ me: { ...next, acc: 4, heading, at: Date.now() } });
      this.push();
    }, step * 1000);
  }

  walk(to: LatLng) {
    this.walkTo = to;
  }

  get walking() {
    return this.walker !== 0;
  }

  endWalk() {
    clearInterval(this.walker);
    this.walker = 0;
    this.walkTo = null;
  }
}

export const locator = new Locator();
export const useMe = () => useSyncExternalStore(locator.subscribe, locator.get);
