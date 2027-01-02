import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { follow, request } from '../../src/client/account';

vi.mock('../../src/client/platform', () => ({ SERVER: '', store: { get: () => null } }));
vi.mock('../../src/client/net', () => ({ net: {} }));
const answer = vi.fn<() => Promise<Response>>();
const got = vi.fn(), wrong = vi.fn();
const after = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
const read = () => follow(() => request<{ n: number }>('/api/leaderboard'), got, wrong);
let online = new Set<() => void>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', answer);
  vi.stubGlobal('addEventListener', (_: string, fn: () => void) => online.add(fn));
  vi.stubGlobal('removeEventListener', (_: string, fn: () => void) => online.delete(fn));
  answer.mockReset().mockRejectedValue(new Error('no signal'));
  got.mockClear();
  wrong.mockClear();
  online = new Set();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('goes on asking without signal, says so, and takes that back once the answer is here', async () => {
  read();
  await after(0);
  expect(wrong).toHaveBeenLastCalledWith('Could not reach the server. Still trying.');
  await after(2);
  expect(answer).toHaveBeenCalledTimes(2);
  answer.mockImplementation(async () => Response.json({ n: 3 }));
  await after(3.9);
  expect(got).not.toHaveBeenCalled();
  await after(0.1);
  expect(got).toHaveBeenCalledExactlyOnceWith({ n: 3 });
  expect(wrong).toHaveBeenLastCalledWith('');
  await after(600);
  expect(answer).toHaveBeenCalledTimes(3);
});

it('asks at once when the signal is back, and twice a minute at most before that', async () => {
  read();
  await after(600);
  const asked = answer.mock.calls.length;
  await after(60);
  expect(answer.mock.calls.length - asked).toBe(2);
  answer.mockImplementation(async () => Response.json({ n: 4 }));
  for (const fn of online) fn();
  await after(0);
  expect(got).toHaveBeenCalledExactlyOnceWith({ n: 4 });
});

it('asks again when the server is broken, and not when it says no', async () => {
  answer.mockImplementation(async () => new Response('down', { status: 503 }));
  read();
  await after(2);
  expect(answer).toHaveBeenCalledTimes(2);
  answer.mockImplementation(async () => Response.json({ error: 'Sign in first.' }, { status: 401 }));
  await after(600);
  expect(answer).toHaveBeenCalledTimes(3);
  expect(wrong).toHaveBeenLastCalledWith('Sign in first.');
  expect(got).not.toHaveBeenCalled();
});

it('stops when the page is closed', async () => {
  const stop = read();
  await after(0);
  stop();
  answer.mockImplementation(async () => Response.json({ n: 5 }));
  await after(600);
  expect(answer).toHaveBeenCalledTimes(1);
  expect(got).not.toHaveBeenCalled();
});
