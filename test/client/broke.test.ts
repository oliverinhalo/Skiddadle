import { beforeEach, describe as group, expect, it, vi } from 'vitest';

vi.mock('../../src/client/platform', () => ({ SERVER: 'https://play.test', native: false }));
vi.mock('../../src/client/update', () => ({ VERSION: '1.0.99' }));

const wrong = (message: string, stack = 'at x (https://play.test/assets/index-Ab_1.js:1:2345)') => Object.assign(new TypeError(message), { stack });
const fetched = vi.fn(async (_url: string, _init: RequestInit) => new Response());

beforeEach(() => {
  vi.resetModules();
  fetched.mockClear();
  vi.stubGlobal('fetch', fetched);
});

group('an error', () => {
  it('is told in few words, with where it was in the code', async () => {
    const { describe } = await import('../../src/client/broke');
    const stack = ['TypeError: no', ...Array.from({ length: 9 }, (_, i) => `    at f (https://play.test/assets/index-Ab_1.js:1:${i})`)].join('\n');
    expect(describe(wrong('x is undefined', stack))).toBe('TypeError: x is undefined\nindex-Ab_1.js:1:0\nindex-Ab_1.js:1:1\nindex-Ab_1.js:1:2\nindex-Ab_1.js:1:3');
  });

  it('says nothing about the game or the place', async () => {
    const { describe } = await import('../../src/client/broke');
    expect(describe(wrong('bad answer from https://play.test/BCDFG?x=1 at 51.50731, -0.16570'))?.split('\n')[0])
      .toBe('TypeError: bad answer from (address) at (number), (number)');
  });

  it('is left alone when it is not from this app', async () => {
    const { describe } = await import('../../src/client/broke');
    for (const it of [null, undefined, 'Script error.', new Error('x'), wrong('x', 'at y (chrome-extension://abc/content.js:1:2)')]) expect(describe(it)).toBeNull();
  });

  it('is sent once, and three in all', async () => {
    const { report } = await import('../../src/client/broke');
    for (const message of ['one', 'one', 'two', 'three', 'four']) report(wrong(message));
    expect(fetched.mock.calls.map(([url, init]) => [url, JSON.parse(init.body as string).what.split('\n')[0]])).toEqual(
      ['one', 'two', 'three'].map((it) => ['https://play.test/api/broke', `TypeError: ${it}`]),
    );
    expect(JSON.parse(fetched.mock.calls[0][1].body as string)).toMatchObject({ version: '1.0.99', app: false });
  });
});
