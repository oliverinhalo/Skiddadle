import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listen = (e: object) => void;
const heard = new Map<string, Set<Listen>>();
const say = (type: string, e: object) => heard.get(type)?.forEach((fn) => fn(e));
const target = {
  addEventListener: (type: string, fn: Listen) => void heard.set(type, (heard.get(type) ?? new Set()).add(fn)),
  removeEventListener: (type: string, fn: Listen) => void heard.get(type)?.delete(fn),
};
const page = { ...target, visibilityState: 'visible' };
const listening = (type: string) => heard.get(type)?.size ?? 0;
const settle = () => vi.advanceTimersByTimeAsync(0);

/** A fresh compass on a phone of this kind. */
async function phone({ iPhone, answer = 'granted' }: { iPhone: boolean; answer?: string }) {
  const requestPermission = vi.fn(async () => {
    if (answer === 'no tap') throw new Error('NotAllowedError');
    return answer;
  });
  vi.stubGlobal('window', Object.assign(globalThis, target, { isSecureContext: true }));
  vi.stubGlobal('document', page);
  vi.stubGlobal('screen', { orientation: { angle: 0 } });
  vi.stubGlobal('DeviceOrientationEvent', iPhone ? { requestPermission } : {});
  if (!iPhone) vi.stubGlobal('ondeviceorientationabsolute', null);
  vi.doMock('../../src/client/platform', () => ({ isIOS: iPhone }));
  const { compass } = await import('../../src/client/compass');
  return { compass, requestPermission, answers: (next: string) => (answer = next) };
}
const android = (way: number, tip = 40) => say('deviceorientationabsolute', { alpha: 360 - way, beta: tip, gamma: 0, absolute: true });

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  heard.clear();
  page.visibilityState = 'visible';
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(globalThis, 'ondeviceorientationabsolute');
});

describe('the compass', () => {
  it('listens only while something needs it and the page can be seen', async () => {
    const { compass } = await phone({ iPhone: false });
    expect(listening('deviceorientationabsolute')).toBe(0);
    const stop = compass.use();
    const other = compass.use();
    await settle();
    android(90);
    expect(compass.get()).toEqual({ state: 'on', poor: false });
    expect(compass.way).toBeCloseTo(90);

    page.visibilityState = 'hidden';
    say('visibilitychange', {});
    expect(listening('deviceorientationabsolute')).toBe(0);
    page.visibilityState = 'visible';
    say('visibilitychange', {});
    await settle();
    expect(listening('deviceorientationabsolute')).toBe(1);

    stop();
    stop();
    expect(listening('deviceorientationabsolute')).toBe(1);
    other();
    expect(listening('deviceorientationabsolute')).toBe(0);
    expect(compass.way).toBeNull();
  });

  it('says so when the phone has none', async () => {
    const { compass } = await phone({ iPhone: false });
    compass.use();
    await settle();
    // Laptops send one of these, with nothing in it.
    say('deviceorientationabsolute', { alpha: null, beta: null, gamma: null, absolute: true });
    await vi.advanceTimersByTimeAsync(3000);
    expect(compass.get().state).toBe('none');
  });

  it('waits for a tap on an iPhone, then uses the way it gives', async () => {
    const { compass, answers } = await phone({ iPhone: true, answer: 'no tap' });
    compass.use();
    await settle();
    expect(compass.get().state).toBe('ask');
    answers('granted');
    compass.allow();
    await settle();
    say('deviceorientation', { alpha: 12, beta: 30, gamma: 0, absolute: false, webkitCompassHeading: 200, webkitCompassAccuracy: 10 });
    expect(compass.get()).toEqual({ state: 'on', poor: false });
    expect(compass.way).toBe(200);
    say('deviceorientation', { alpha: 12, beta: 30, gamma: 0, absolute: false, webkitCompassHeading: 200, webkitCompassAccuracy: -1 });
    expect(compass.get().poor).toBe(true);
    expect(compass.trusted).toBeNull();
  });

  it('takes no for an answer', async () => {
    const { compass } = await phone({ iPhone: true, answer: 'denied' });
    compass.use();
    await settle();
    expect(compass.get().state).toBe('blocked');
    expect(listening('deviceorientation')).toBe(0);
  });

  it('takes a quick look for the voice, and never asks an iPhone for one', async () => {
    const { compass } = await phone({ iPhone: false });
    const look = compass.glance();
    await settle();
    android(45);
    await vi.advanceTimersByTimeAsync(300);
    expect(await look).toBeCloseTo(45);
    expect(listening('deviceorientationabsolute')).toBe(0);
    // Upside down in a pocket, it could be pointing anywhere.
    const pocketed = compass.glance();
    await settle();
    android(45, -80);
    await vi.advanceTimersByTimeAsync(300);
    expect(await pocketed).toBeNull();

    vi.resetModules();
    const iPhone = await phone({ iPhone: true });
    expect(await iPhone.compass.glance()).toBeNull();
    expect(iPhone.requestPermission).not.toHaveBeenCalled();
  });
});
