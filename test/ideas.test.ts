import { describe, expect, it } from 'vitest';
import { IDEAS, ideaOf, ideaRules } from '../src/shared/ideas';
import { DEFAULTS, type Settings, infectionOn, mergeSettings, rescueOn, vipOn } from '../src/shared/settings';

describe('game ideas', () => {
  it('are games that the server plays just as they say', () => {
    for (const idea of IDEAS) {
      const s = mergeSettings(DEFAULTS, ideaRules(idea));
      expect(s, idea.name).toMatchObject(ideaRules(idea));
      expect(ideaOf(s)?.name).toBe(idea.name);
      // A twist that something else turns off would be a promise that the game does not keep.
      expect([rescueOn(s), vipOn(s)], idea.name).toEqual([!!idea.settings.rescue, !!idea.settings.vip]);
    }
  });

  it('keep their word in a lobby that had teams', () => {
    for (const idea of IDEAS) {
      const s = mergeSettings({ ...DEFAULTS, teams: 3 }, ideaRules(idea));
      expect(vipOn(s), idea.name).toBe(!!idea.settings.vip);
      if (idea.what.includes('whoever is caught hunts')) expect(infectionOn(s), idea.name).toBe(true);
    }
  });

  it('leave nothing of the last one, and what is about the people alone', () => {
    const mine: Settings = { ...DEFAULTS, hunters: 3, patchy: true, captions: false, teams: 3, swap: 4, powerups: 0 };
    let s = mine;
    for (const idea of [...IDEAS, ...IDEAS.toReversed()]) s = mergeSettings(s, ideaRules(idea));
    expect(s).toEqual({ ...DEFAULTS, hunters: 3, patchy: true, captions: false, teams: 0, ...IDEAS[0].settings });
    expect(mergeSettings(mine, ideaRules(IDEAS[0])).teams).toBe(3);
  });

  it('are over as soon as the host changes one of their rules', () => {
    const s = mergeSettings(DEFAULTS, ideaRules(IDEAS[0]));
    expect(ideaOf({ ...s, hunters: 2 })?.name).toBe(IDEAS[0].name);
    expect(ideaOf({ ...s, duration: 45 })).toBeUndefined();
    expect(ideaOf(DEFAULTS)).toBeUndefined();
  });

  it('say in the README what they are', async () => {
    const { readFileSync } = await import('node:fs');
    const readme = readFileSync('README.md', 'utf8');
    for (const { name, what, settings } of IDEAS) expect(readme).toContain(`| **${name}** | ${settings.duration} min | ${what.replace(/\.$/, '')} |`);
  });
});
