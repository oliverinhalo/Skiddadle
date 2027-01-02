import { beforeEach, expect, it, vi } from 'vitest';
import type { LogEntry, PublicPlayer, Replay, StateMsg } from '../../src/shared/protocol';
import { SITE_NAME } from '../../src/shared/vars';
import { planZone } from '../../src/shared/zone';

vi.hoisted(() => {
  vi.stubGlobal('navigator', { language: 'en-GB' });
  vi.stubGlobal('location', { host: 'example.com' });
  vi.stubGlobal('document', { fonts: { load: async () => [] } });
});
vi.mock('../../src/client/net', () => ({ net: {} }));
const { posterOn } = await import('../../src/client/screens/poster');

/** Writes down what is written, and forgets the rest. */
let said: string[] = [];
let shapes: string[] = [];
let discs: number[] = [];
const g = new Proxy({} as Record<string, unknown>, {
  get: (kept, what: string) => {
    if (what === 'fillText') return (text: string) => said.push(text);
    if (what === 'measureText') return (text: string) => ({ width: text.length * 10 });
    if (what === 'arc' || what === 'rect') return (x: number) => (what === 'arc' && discs.push(x), shapes.push(what));
    return kept[what] ?? (() => {});
  },
  set: (kept, what: string, value) => ((kept[what] = value), true),
}) as unknown as CanvasRenderingContext2D;

const MIN = 60_000;
const zone = { type: 'circle' as const, center: { lat: 51.5, lng: -0.16 }, radius: 300 };
const player = (id: string, startRole: string, more: Partial<PublicPlayer> = {}) =>
  ({ id, name: id, startRole, role: startRole, catches: 0, distance: 100, caughtAt: null, caughtBy: null, caughtHow: null, caughtProof: null, points: 0, team: null, ...more }) as PublicPlayer;
const state = (infection: boolean) => ({
  players: [player('Ada', 'hunter'), player('Bob', 'runner', { caughtAt: 5 * MIN, caughtBy: 'Ada', caughtHow: 'tag' }), player('Cat', 'runner')],
  game: { startedAt: 0, endedAt: 10 * MIN, winner: 'runners', practice: false, teams: null, objectives: null, zone, settings: { infection, teams: 0, objectives: 0 } },
}) as unknown as StateMsg;
const track = (to: number) => Array.from({ length: to / 5000 }, (_, i): [number, number, number] => [i * 5000, 51.5 + i / 1e5, -0.16]);
const replay = {
  plan: planZone(zone, 0, 10 * MIN, { stages: 0, finalPct: 15, wander: false }, () => 0.5),
  tracks: { Ada: track(10 * MIN), Bob: track(10 * MIN), Cat: track(10 * MIN) },
  freed: [], log: [{ kind: 'released', at: 0 }, { kind: 'caught', id: 'Bob', by: 'Ada', how: 'tag', proof: 'code', at: 5 * MIN }] satisfies LogEntry[],
} as unknown as Replay;

beforeEach(() => {
  said = [];
  shapes = [];
});

it('ends with who won', async () => {
  (await posterOn(g, state(true), replay)).poster();
  expect(said.slice(0, 2)).toEqual(['Runners win', '1 of 2 got away']);
  expect(said.slice(-2)).toEqual([SITE_NAME, 'example.com']);
});

it('says at every moment how it stands, and who was just caught', async () => {
  const { moment } = await posterOn(g, state(true), replay);
  const at = (t: number) => {
    said = [];
    moment(t, 50);
    return said.slice(0, 2);
  };
  expect(at(0)).toEqual(['0:00', '2 of 2 still free']);
  expect(at(5 * MIN - 1000)).toEqual(['4:59', '2 of 2 still free']);
  expect(at(5 * MIN + 1000)).toEqual(['5:01', 'Ada caught Bob']);
  expect(at(7 * MIN)).toEqual(['7:00', '1 of 2 still free']);
});

it('turns a caught runner into a hunter, or takes them off', async () => {
  const pips = async (infection: boolean) => {
    const { moment } = await posterOn(g, state(infection), replay);
    shapes = [];
    moment(7 * MIN, 50);
    // One square is the edge of the paper, and each player is drawn twice.
    return [shapes.filter((s) => s === 'rect').length - 1, shapes.filter((s) => s === 'arc').length].map((n) => n / 2);
  };
  expect(await pips(true)).toEqual([2, 1]);
  expect(await pips(false)).toEqual([1, 1]);
});

it('closes in when the zone has, without a leap, and ends with the whole of it', async () => {
  // Two runners who stay put, 40 metres apart, in a zone that shrinks to a quarter after five of the ten minutes.
  const stay = (lng: number) => [[0, 51.5, lng], [10 * MIN, 51.5, lng]] as Replay['tracks'][string];
  const two = { ...state(false), players: [player('Bob', 'runner'), player('Cat', 'runner')] };
  const plan = planZone(zone, 0, 10 * MIN, { stages: 1, finalPct: 25, wander: false }, () => 0.5);
  const { moment, poster } = await posterOn(g, two, { ...replay, plan, tracks: { Bob: stay(-0.16), Cat: stay(-0.16 + 40 / 69_300) }, log: [] });
  const gap = (draw: () => void) => {
    discs = [];
    draw();
    return Math.abs(discs[0] - discs.at(-1)!);
  };
  // A video of twelve seconds, with thirty pictures a second.
  const pace = (10 * MIN) / 12_000;
  const gaps = Array.from({ length: 361 }, (_, i) => gap(() => moment((i / 360) * 10 * MIN, pace)));
  expect(gaps[0]).toBeCloseTo(gap(poster), 5);
  expect(gaps[150]).toBeCloseTo(gaps[0], 5);
  expect(gaps[360] / gaps[0]).toBeCloseTo(4, 1);
  for (let i = 1; i < gaps.length; i++) {
    expect(gaps[i] / gaps[i - 1]).toBeGreaterThan(0.999);
    expect(gaps[i] / gaps[i - 1]).toBeLessThan(1.09);
  }
});
