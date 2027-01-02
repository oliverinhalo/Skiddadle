import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MOST_GAMES, forgetGame, inShort, saveGame, yourGameOf, yourGames } from '../../src/client/yourGames';
import { DEFAULTS, type Settings } from '../../src/shared/settings';

const phone = vi.hoisted(() => ({ kept: {} as Record<string, string>, full: false }));
vi.mock('../../src/client/platform', () => ({
  store: {
    get: (key: string, fallback: unknown) => (key in phone.kept ? JSON.parse(phone.kept[key]) : fallback),
    set: (key: string, value: unknown) => !phone.full && !!(phone.kept[key] = JSON.stringify(value)),
  },
}));
vi.hoisted(() => vi.stubGlobal('navigator', { language: 'en-GB' }));
vi.mock('../../src/client/net', () => ({ net: {} }));
beforeEach(() => Object.assign(phone, { kept: {}, full: false }));

const game = (patch: Partial<Settings>): Settings => ({ ...DEFAULTS, ...patch });
const names = () => yourGames().map((it) => it.name);

describe('rules that a host saved', () => {
  it('come back as they were, and are known until something about them changes', () => {
    const rules = game({ duration: 45, teams: 3, hunters: 2, questions: true, patchy: true, captions: false });
    expect(saveGame('  Scout night ', rules)).toBe(true);
    expect(yourGames()).toEqual([{ name: 'Scout night', settings: rules }]);
    expect(yourGameOf(rules)?.name).toBe('Scout night');
    expect(yourGameOf({ ...rules, hunters: 3 })).toBeUndefined();
  });

  it('replace the one with the same name, and never push out another', () => {
    for (let i = 1; i <= MOST_GAMES; i++) expect(saveGame(`Game ${i}`, game({ duration: 5 * i }))).toBe(true);
    expect(saveGame('One too many', DEFAULTS)).toBe(false);
    expect(saveGame('game 3', game({ duration: 120 }))).toBe(true);
    expect(names()).toEqual(['game 3', 'Game 8', 'Game 7', 'Game 6', 'Game 5', 'Game 4', 'Game 2', 'Game 1']);
    expect(yourGames()[0].settings.duration).toBe(120);
  });

  it('say so when they have no name or the phone has no room', () => {
    expect(saveGame('   ', DEFAULTS)).toBe(false);
    phone.full = true;
    expect(saveGame('Scout night', DEFAULTS)).toBe(false);
  });

  it('come back to the same place after a slip', () => {
    for (const name of ['c', 'b', 'a']) saveGame(name, DEFAULTS);
    const undo = forgetGame('b');
    expect(names()).toEqual(['a', 'c']);
    undo();
    undo();
    expect(names()).toEqual(['a', 'b', 'c']);
  });

  it('survive an older version of the app, and whatever else is on the phone', () => {
    const { linger: _, ...older } = game({ duration: 60 });
    phone.kept.rules = JSON.stringify([{ name: 'Old', settings: older }, null, 7, { name: 'No rules' }, { settings: DEFAULTS }, { name: 'Wild', settings: { duration: 9999, rescue: 'yes', indoors: true } }]);
    expect(yourGames()).toEqual([{ name: 'Old', settings: game({ duration: 60 }) }, { name: 'Wild', settings: game({ duration: 180 }) }]);
    phone.kept.rules = '"nonsense"';
    expect(yourGames()).toEqual([]);
  });

  it('say in short what is different about them', () => {
    expect(inShort(DEFAULTS)).toBe('Ping every 2 min');
    expect(inShort(game({ pingEvery: 60, objectives: 1, rescue: true, vip: true, infection: false }))).toBe('Ping every 1 min, 1 objective, rescue, VIP');
    // What another rule turns off is not promised.
    expect(inShort(game({ teams: 2, vip: true, infection: false, compassOnly: true }))).toBe('Ping every 2 min, 2 teams, compass only');
  });
});
