import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NEEDS_PASS, POINTS, type Replay, type StateMsg } from '../src/shared/protocol';
import { Room } from './room';

const CENTER = { lat: 51.5073, lng: -0.1657 };

beforeEach(() => void vi.useFakeTimers({ now: 1_700_000_000_000 }));
afterEach(() => void vi.useRealTimers());

async function lobby(room: Room) {
  const ada = await room.phone({ t: 'join', name: 'Ada', hostKey: room.hostKey });
  const bob = await room.phone({ t: 'join', name: 'Bob' });
  await vi.advanceTimersByTimeAsync(1000);
  await ada.say({ t: 'zone', zone: { type: 'circle', center: CENTER, radius: 500 } });
  await ada.say({ t: 'pin', id: ada.id, pin: 'hunter' });
  return { ada, bob };
}

const accountsFor = (claimHostPass: (accountId: string, gameId: string) => Promise<boolean>) => ({
  getByName: () => ({ claimHostPass, recordModes: async () => {} }),
});

it('uses a game pass only when the host starts, and only once per room', async () => {
  const claimed = new Set<string>();
  const attempts: string[] = [];
  let passes = 1;
  const accounts = accountsFor(async (accountId, gameId) => {
    expect(accountId).toBe('user-1');
    if (claimed.has(gameId)) return true;
    attempts.push(gameId);
    if (!passes) return false;
    passes--;
    claimed.add(gameId);
    return true;
  });
  const room = await Room.open(false, { ACCOUNTS: accounts }, 'user-1');
  const { ada, bob } = await lobby(room);
  expect(attempts).toEqual([]);

  await ada.say({ t: 'start' });
  await vi.advanceTimersByTimeAsync(1000);
  expect(attempts).toHaveLength(1);
  expect(attempts[0]).toMatch(/^BCDFG:\d+$/);
  expect(passes).toBe(0);
  expect(ada.state.game.phase).toBe('hiding');
  expect(bob.state.game.phase).toBe('hiding');

  await ada.say({ t: 'end' });
  await vi.advanceTimersByTimeAsync(1000);
  await ada.say({ t: 'again' });
  await vi.advanceTimersByTimeAsync(1000);
  await ada.say({ t: 'start' });
  await vi.advanceTimersByTimeAsync(1000);
  expect(attempts).toHaveLength(1);
  expect(claimed.size).toBe(1);
  expect(ada.state.game.phase).toBe('hiding');
});

it('keeps the lobby open and explains when no game pass is available to start', async () => {
  const accounts = accountsFor(async () => false);
  const room = await Room.open(false, { ACCOUNTS: accounts }, 'user-1');
  const { ada, bob } = await lobby(room);
  await ada.say({ t: 'start' });
  await vi.advanceTimersByTimeAsync(1000);
  expect(ada.state.game.phase).toBe('lobby');
  expect(bob.state.game.phase).toBe('lobby');
  expect(ada.last('error')?.msg).toBe(NEEDS_PASS);
});

it('keeps the host who goes to pay, also if the server sleeps meanwhile, but not for ever', async () => {
  let passes = 0;
  const room = await Room.open(false, { ACCOUNTS: accountsFor(async () => passes > 0) }, 'user-1');
  const { ada, bob } = await lobby(room);
  await ada.say({ t: 'start' });
  const { token } = ada.last('welcome')!;
  await ada.hangUp();
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  await room.settled();
  await room.wake();
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  passes = 1;
  const back = await room.phone({ t: 'resume', token });
  await vi.advanceTimersByTimeAsync(1000);
  expect(back.state.you.host).toBe(true);
  await back.say({ t: 'start' });
  await vi.advanceTimersByTimeAsync(1000);
  expect(bob.state.game.phase).toBe('hiding');
  await back.say({ t: 'end' });
  await back.say({ t: 'again' });
  // They only get that long for the game that took a pass.
  await back.hangUp();
  await vi.advanceTimersByTimeAsync(100_000);
  expect(bob.state.you.host).toBe(true);
});

it('lets somebody else take over from a host who went to pay and never came back', async () => {
  const room = await Room.open(false, { ACCOUNTS: accountsFor(async () => false) }, 'user-1');
  const { ada, bob } = await lobby(room);
  await ada.say({ t: 'start' });
  await ada.hangUp();
  await vi.advanceTimersByTimeAsync(14 * 60_000);
  expect(bob.state.you.host).toBe(false);
  await vi.advanceTimersByTimeAsync(2 * 60_000);
  expect(bob.state.you.host).toBe(true);
});

it('takes the pass of whoever is the host by now, if whoever made the game has none left', async () => {
  const asked: string[] = [];
  const room = await Room.open(false, { ACCOUNTS: accountsFor(async (who) => !!asked.push(who) && who === 'user-2') }, 'user-1');
  const ada = await room.phone({ t: 'join', name: 'Ada', hostKey: room.hostKey }, 'user-1');
  const bob = await room.phone({ t: 'join', name: 'Bob' }, 'user-2');
  await vi.advanceTimersByTimeAsync(1000);
  await ada.say({ t: 'zone', zone: { type: 'circle', center: CENTER, radius: 500 } });
  await ada.say({ t: 'start' });
  await vi.advanceTimersByTimeAsync(1000);
  expect(bob.state.game.phase).toBe('lobby');
  expect(asked).toEqual(['user-1']);
  await ada.say({ t: 'host', id: bob.id });
  await bob.say({ t: 'start' });
  await vi.advanceTimersByTimeAsync(1000);
  expect(bob.state.game.phase).toBe('hiding');
  expect(asked).toEqual(['user-1', 'user-1', 'user-2']);
});

it('saves every round, with the points of that round, also when the host plays again at once', async () => {
  const saved: { id: string; who: string; score?: number; steps: number; phase: string }[] = [];
  const later: [id: string, who: string, steps: number][] = [];
  const steps = (replay: Replay) => Object.values(replay.tracks).flat().length;
  const accounts = { getByName: () => ({
    claimHostPass: async () => true,
    recordModes: async () => {},
    recordRun: async (id: string, who: string, state: StateMsg, replay: Replay, score?: number) => !!saved.push({ id, who, score, steps: steps(replay), phase: state.game.phase }),
    completeRun: async (id: string, who: string, _: StateMsg, replay: Replay) => void later.push([id, who, steps(replay)]),
  }) };
  const room = await Room.open(false, { ACCOUNTS: accounts }, 'user-1');
  const ada = await room.phone({ t: 'join', name: 'Ada', hostKey: room.hostKey }, 'user-1');
  const bob = await room.phone({ t: 'join', name: 'Bob' }, 'user-2');
  await vi.advanceTimersByTimeAsync(1000);
  await ada.say({ t: 'zone', zone: { type: 'circle', center: CENTER, radius: 500 } });
  await ada.say({ t: 'settings', patch: { headStart: 0 } });
  await ada.say({ t: 'pin', id: ada.id, pin: 'hunter' });
  for (let round = 0; round < 3; round++) {
    await ada.say({ t: 'start' });
    await vi.advanceTimersByTimeAsync(5000);
    await bob.say({ t: 'loc', ...CENTER, acc: 5 });
    await vi.advanceTimersByTimeAsync(5000);
    await ada.say({ t: 'end' });
    // The last one they look at for a while, and one phone hands in where it was only then.
    if (round === 2) {
      await vi.advanceTimersByTimeAsync(5000);
      const at = ada.state.game.startedAt;
      await bob.say({ t: 'trail', steps: [[at + 2000, CENTER.lat, CENTER.lng], [at + 8000, CENTER.lat, CENTER.lng]] });
      await vi.advanceTimersByTimeAsync(5000);
    }
    await ada.say({ t: 'again' });
  }
  await vi.advanceTimersByTimeAsync(5000);
  const ids = [...new Set(saved.map((s) => s.id))];
  expect(ids).toHaveLength(3);
  for (const id of ids) {
    const round = saved.filter((s) => s.id === id);
    expect(new Set(round.map((s) => s.who))).toEqual(new Set(['user-1', 'user-2']));
    for (const s of round) expect(s).toMatchObject({ phase: 'ended', score: s.who === 'user-2' ? POINTS.away : 0 });
  }
  expect(bob.state.players.find((p) => p.id === bob.id)!.points).toBe(3 * POINTS.away);
  const before = saved.find((s) => s.id === ids[2])!.steps;
  expect(later.map(([id, who]) => [id, who])).toEqual([[ids[2], 'user-1'], [ids[2], 'user-2']]);
  for (const [, , n] of later) expect(n).toBeGreaterThan(before);
});

it('gives a guest the round they just played if they make an account after it, and nobody who opted out with it', async () => {
  const saved: { id: string; who: string; score?: number; state: StateMsg; replay: Replay }[] = [];
  let gone: string[] = [];
  const accounts = { getByName: () => ({
    claimHostPass: async () => true,
    recordModes: async () => {},
    gone: async (ids: string[]) => ids.filter((id) => gone.includes(id)),
    recordRun: async (id: string, who: string, state: StateMsg, replay: Replay, score?: number) => !!saved.push({ id, who, score, state, replay }),
    completeRun: async () => {},
  }) };
  const room = await Room.open(false, { ACCOUNTS: accounts }, 'user-1');
  const ada = await room.phone({ t: 'join', name: 'Ada', hostKey: room.hostKey }, 'user-1');
  const [bob, cat, dan] = [await room.phone({ t: 'join', name: 'Bob' }), await room.phone({ t: 'join', name: 'Cat' }), await room.phone({ t: 'join', name: 'Dan' })];
  await vi.advanceTimersByTimeAsync(1000);
  await ada.say({ t: 'zone', zone: { type: 'circle', center: CENTER, radius: 500 } });
  await ada.say({ t: 'settings', patch: { headStart: 0 } });
  await ada.say({ t: 'pin', id: ada.id, pin: 'hunter' });
  await cat.say({ t: 'archive', on: false });
  await ada.say({ t: 'start' });
  for (let i = 0; i < 4; i++) {
    await vi.advanceTimersByTimeAsync(3000);
    for (const p of [ada, bob, cat, dan]) await p.say({ t: 'loc', lat: CENTER.lat + i * 1e-4, lng: CENTER.lng, acc: 5 });
  }
  await ada.say({ t: 'end' });
  await vi.advanceTimersByTimeAsync(5000);
  expect(saved.map((s) => s.who)).toEqual(['user-1']);
  expect(ada.state).toMatchObject({ game: { savedBy: 1 }, you: { saved: true } });
  expect(bob.state).toMatchObject({ game: { savedBy: 1 }, you: { saved: false } });

  // On the same screen still.
  const back = async (who: typeof bob, account: string) => {
    const phone = await room.phone({ t: 'resume', token: who.last('welcome')!.token }, account);
    await vi.advanceTimersByTimeAsync(2000);
    return phone;
  };
  const bob2 = await back(bob, 'user-2');
  const { startedAt } = bob.state.game;
  expect(saved).toHaveLength(2);
  expect(saved[1]).toMatchObject({ id: saved[0].id, who: 'user-2', score: POINTS.away, state: { you: { id: bob.id }, game: { phase: 'ended', startedAt } } });
  const names = (s: StateMsg) => s.players.map((p) => p.name);
  expect(names(saved[1].state)).toEqual(['Ada', 'Bob', 'Anonymous', 'Dan']);
  expect(saved[1].replay.tracks[cat.id]).toBeUndefined();
  expect(saved[1].replay.tracks[bob.id].length).toBeGreaterThan(1);
  expect(bob2.state).toMatchObject({ game: { savedBy: 2 }, you: { saved: true } });
  expect(bob2.got).toContainEqual({ t: 'event', e: { kind: 'saved' } });
  await back(bob2, 'user-2');
  expect(saved).toHaveLength(2);
  // Whoever opted out of it does not get it either.
  await back(cat, 'user-3');
  expect(saved).toHaveLength(2);

  // After the host plays again, and after the server slept. Ada has deleted her account meanwhile.
  await ada.say({ t: 'again' });
  await vi.advanceTimersByTimeAsync(5000);
  await room.wake();
  gone = ['user-1'];
  await back(dan, 'user-4');
  expect(saved).toHaveLength(3);
  expect(saved[2]).toMatchObject({ id: saved[0].id, who: 'user-4', state: { you: { id: dan.id }, game: { phase: 'ended' } } });
  expect(names(saved[2].state)).toEqual(['Anonymous', 'Bob', 'Anonymous', 'Dan']);
  expect(saved[2].replay.tracks[ada.id]).toBeUndefined();
});

it('saves the round for whoever has an account, even if it cannot be kept for the guests', async () => {
  const saved: string[] = [];
  const accounts = { getByName: () => ({
    claimHostPass: async () => true, recordModes: async () => {}, gone: async () => [],
    recordRun: async (_: string, who: string) => !!saved.push(who),
  }) };
  const room = await Room.open(false, { ACCOUNTS: accounts }, 'user-1');
  const set = room.kv.set.bind(room.kv);
  room.kv.set = (key, value) => {
    if (key === 'lastRound') throw new Error('Too big');
    return set(key, value);
  };
  const ada = await room.phone({ t: 'join', name: 'Ada', hostKey: room.hostKey }, 'user-1');
  const bob = await room.phone({ t: 'join', name: 'Bob' });
  await vi.advanceTimersByTimeAsync(1000);
  await ada.say({ t: 'zone', zone: { type: 'circle', center: CENTER, radius: 500 } });
  await ada.say({ t: 'start' });
  await vi.advanceTimersByTimeAsync(3000);
  await ada.say({ t: 'end' });
  await vi.advanceTimersByTimeAsync(5000);
  expect(saved).toEqual(['user-1']);
  await room.phone({ t: 'resume', token: bob.last('welcome')!.token }, 'user-2');
  await vi.advanceTimersByTimeAsync(2000);
  expect(saved).toEqual(['user-1']);
});
