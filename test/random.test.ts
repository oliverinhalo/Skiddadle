import { describe, expect, it } from 'vitest';
import { Game, type Player, Refused } from '../src/server/game';
import { type LatLng, distance, offset } from '../src/shared/geo';
import { type ClientMsg, type GameEvent, OBJECTIVE_RANGE, SAYINGS, type StateMsg, isReferee } from '../src/shared/protocol';
import { ASKS, ASKS_EACH } from '../src/shared/questions';
import { DEFAULTS, PLAYS, RANGES, type Settings, infectionOn, rescueOn, vipOn } from '../src/shared/settings';

/**
 * Whole games in which everybody does anything at any time, also what no screen of ours would send. Whatever happens,
 * nobody may learn what they should not, and a game has to make sense and come to an end.
 * `GAMES=5000 FROM=1 npx vitest run test/random.test.ts` plays more of them, and `GAMES=1 FROM=77` only number 77.
 */
const GAMES = Number(process.env.GAMES ?? 40), FROM = Number(process.env.FROM ?? 1);

const CENTER = { lat: 51.5073, lng: -0.1657 };
const START = 1_700_000_000_000;

function dice(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const upTo = (n: number) => Math.floor(next() * n);
  return { next, upTo, chance: (p: number) => next() < p, pick: <T>(all: readonly T[]): T => all[upTo(all.length)] };
}
type Dice = ReturnType<typeof dice>;

/** What a phone could send that makes no sense. */
const junk = (d: Dice) => d.pick<unknown>([null, undefined, NaN, -1, 1e308, '', 'x'.repeat(5000), [], {}, true, '__proto__', { lat: 'a', lng: null }, { lat: 1e9, lng: 1e9 }, [[]]]);

const KINDS = [
  'leave', 'name', 'gps', 'battery', 'stops', 'loc', 'trail', 'settings', 'zone', 'pin', 'role', 'team', 'shuffle', 'hunting', 'teamName', 'kick', 'host', 'longer', 'same', 'bots',
  'start', 'end', 'again', 'pause', 'ok', 'carryOn', 'catch', 'caught', 'claim', 'answer', 'judge', 'witness', 'heard', 'ghost', 'decoy', 'scan', 'say',
  'mark', 'text', 'ask', 'grant', 'free', 'noise', 'mute', 'try', 'houseRules', 'meet', 'remind', 'question',
] as const;

/** Rules nobody would think of putting together. */
function rules(d: Dice): Partial<Settings> {
  const all: Record<string, unknown> = {};
  for (const [key, usual] of Object.entries(DEFAULTS)) {
    if (typeof usual === 'boolean') all[key] = d.chance(0.5);
    else if (key in RANGES) {
      const [min, max] = RANGES[key as keyof typeof RANGES];
      all[key] = d.chance(0.3) ? d.pick([min, max]) : min + d.upTo(max - min + 1);
    }
  }
  return { ...all, play: d.pick(PLAYS), swap: d.chance(0.4) ? 0 : 1 + d.upTo(3), penalty: d.pick(['reveal', 'out'] as const), duration: 5 + d.upTo(3), headStart: d.upTo(60), pingEvery: 10 + d.upTo(60), grace: 5 + d.upTo(30), linger: d.chance(0.5) ? 0 : 1 + d.upTo(3), teams: d.chance(0.6) ? 0 : d.upTo(5) };
}

/** Something a player might do just now. */
function move(d: Dice, game: Game, p: Player, near: () => LatLng): ClientMsg {
  const other = d.pick(game.d.players);
  const claim = game.d.claims.find((c) => c.id === p.id || c.judge === p.id);
  if (claim && d.chance(0.5)) {
    const yes = d.chance(0.5);
    return claim.judge === p.id ? { t: 'judge', by: claim.by, id: claim.id, yes } : { t: 'answer', by: claim.by, yes };
  }
  const back = p.id === game.d.hostId && game.d.players.find((q) => q.like);
  if (back && d.chance(0.5)) return { t: 'same', id: back.id, yes: d.chance(0.8) };
  switch (d.upTo(24)) {
    case 0: return { t: 'claim', id: other.id };
    case 1: return { t: 'catch', tag: d.chance(0.6) ? other.tag : String(d.upTo(10000)).padStart(4, '0') };
    case 2: return d.chance(0.3) ? { t: 'caught', ...(d.chance(0.7) ? { by: other.id } : {}) } : { t: 'ghost' };
    case 3: return { t: 'decoy', at: near() };
    case 4: return d.chance(0.5) ? { t: 'scan' } : { t: 'question', ask: d.pick(ASKS) };
    case 5: return { t: 'say', what: d.pick([...Object.keys(SAYINGS.runner), ...Object.keys(SAYINGS.hunter)]) as 'near' };
    case 6: return { t: 'mark', at: d.chance(0.2) ? null : near() };
    case 7: return { t: 'text', to: d.pick(['team', 'all']), text: `Line ${d.upTo(1000)}` };
    case 8: return { t: 'ask', on: d.chance(0.8) };
    case 9: return { t: 'grant', id: other.id, ok: d.chance(0.7) };
    case 10: return { t: 'witness', on: d.chance(0.8) };
    case 11: case 12: return { t: 'heard', heard: game.d.players.filter((q) => q.beacon && d.chance(0.5)).map((q) => [q.beacon, -30 - d.upTo(70)]) };
    case 13: return { t: 'battery', low: d.chance(0.5) ? d.upTo(20) : null };
    case 14: return { t: 'gps', gps: d.pick(['ok', 'denied', 'none']) };
    case 15: return d.chance(0.2) ? { t: 'pause', help: d.chance(0.7) } : { t: 'ok' };
    case 16: return d.chance(0.5) ? { t: 'free', tag: other.tag } : { t: 'carryOn' };
    case 17: return d.chance(0.3) ? { t: 'role', id: other.id, role: d.pick(['hunter', 'runner', 'out']) } : { t: 'stops', on: d.chance(0.5) };
    case 18: return d.chance(0.05) ? { t: 'end' } : d.chance(0.15) ? { t: 'longer' } : { t: 'ok' };
    case 19: return d.chance(0.1) ? { t: 'kick', id: other.id } : d.chance(0.3) ? { t: 'host', id: other.id } : { t: 'ok' };
    case 20: return d.chance(0.1) ? { t: 'leave' } : { t: 'ok' };
    case 21: return { t: 'team', id: other.id, team: d.upTo(5) };
    default: return { t: d.pick(KINDS), at: junk(d), id: junk(d), by: junk(d), tag: junk(d), text: junk(d), to: junk(d), what: junk(d), heard: junk(d), steps: junk(d), lat: junk(d), lng: junk(d), acc: junk(d), zone: junk(d), patch: junk(d), name: 'Zed', role: junk(d), pin: junk(d), team: junk(d), n: junk(d), low: junk(d), gps: junk(d) } as unknown as ClientMsg;
  }
}

/** Every number in there has to be one. */
function numbers(what: unknown, path = ''): void {
  if (typeof what === 'number' && !Number.isFinite(what)) throw new Error(`${path} is ${what}`);
  if (what && typeof what === 'object') for (const [k, v] of Object.entries(what)) numbers(v, `${path}.${k}`);
}

/** Where a point is in there, the first time, written either way. */
function find(what: unknown, at: LatLng, path = ''): string | null {
  if (!what || typeof what !== 'object') return null;
  const [lat, lng] = Array.isArray(what) ? what : [(what as LatLng).lat, (what as LatLng).lng];
  if (lat === at.lat && lng === at.lng) return path;
  for (const [k, v] of Object.entries(what)) {
    const deeper = find(v, at, `${path}.${k}`);
    if (deeper) return deeper;
  }
  return null;
}

/** Nobody is told more than the rules say. */
function secrets(game: Game, p: Player, view: StateMsg) {
  const { d } = game;
  const said = JSON.stringify(view);
  // Sees everyone who plays.
  const referee = isReferee(p, d.phase);
  for (const q of d.players) {
    if (q.token && said.includes(q.token)) throw new Error(`${p.name} has the key of ${q.name}`);
    if (q !== p && q.fix && game.running) {
      const at = { lat: Math.round(q.fix.lat * 1e6) / 1e6, lng: Math.round(q.fix.lng * 1e6) / 1e6 };
      const old = q.pings.some((g) => g.lat === at.lat && g.lng === at.lng);
      // Now and then two people do stand in exactly the same spot, or on one that everybody may know.
      const others = Object.fromEntries(d.players.filter((o) => o !== q).map((o) => [o.id, null]));
      const seen = find({ ...view, live: { ...view.live, ...others }, pings: { ...view.pings, ...others }, marks: {}, game: { claims: view.game.claims }, you: { ...view.you, lastPing: null } }, at);
      const help = !!d.pause?.help.includes(q.id);
      if (!seen || q.wait) continue;
      if (!game.insider(p)) throw new Error(`${p.name} only watches, and sees ${q.name} in ${seen}`);
      if (help) continue;
      const mine = game.side(p), theirs = game.side(q);
      if (referee && theirs !== 'out') continue;
      if (mine === 'runner' && theirs === 'runner' && (!d.settings.teams || p.team === q.team) && d.settings.runnersTogether) continue;
      const going = d.surprise?.what;
      if (theirs === 'runner' && !q.exposed && !q.lingers && !(going === 'lights' && mine !== 'runner') && !(old && mine !== 'runner' && !d.settings.compassOnly && !d.settings.questions)) throw new Error(`${p.name}, a ${mine}, sees the runner ${q.name} in ${seen}`);
      if (theirs === 'hunter' && mine === 'runner' && (!d.settings.huntersLive || going === 'vanish') && !old) throw new Error(`${p.name}, a runner, sees the hunter ${q.name} in ${seen}`);
      if (theirs === 'out') throw new Error(`${p.name} sees ${q.name}, who is out, in ${seen}`);
    }
  }
  if (said.includes(d.hostKey)) throw new Error('the host key went out');
  if (view.you.tag !== p.tag || said.split('"tag":').length !== 2) throw new Error('a code went to someone else');
  if (game.running && game.side(p) !== 'runner' && !referee) {
    if (view.game.vip) throw new Error(`${p.name} knows the VIP`);
    if (view.game.objectives?.open.some((o) => o.held)) throw new Error('a hunter sees an objective being taken');
    if (view.game.waiting.some((w) => w.held && w.id !== p.id)) throw new Error('a hunter sees a rescue');
  }
  if (d.settings.indoors && (view.game.zone || view.game.live || view.game.waiting.length || Object.keys(view.live).length)) throw new Error('there is a place in a game indoors');
  if (view.you.thaw && view.you.thaw.id !== p.id && game.side(p) !== 'runner') throw new Error(`${p.name}, a hunter, sees somebody being set free`);
  const { asking } = view.game;
  if (asking) {
    if (!d.settings.questions || game.side(p) === 'runner' || !game.tookPart(p)) throw new Error(`${p.name}, a ${game.side(p)}, sees the clues`);
    if (asking.left < 0 || asking.left > ASKS_EACH) throw new Error(`${p.name} has ${asking.left} questions left`);
    for (const c of asking.clues) for (const id of [...c.yes, ...c.no]) if (game.player(id)?.role !== 'runner') throw new Error(`a clue about ${id}, who is no runner`);
    // Where the ping saw them stays on the server.
    for (const spot of Object.values(d.asking!.spots)) if (find(view.game.asking, spot) && !asking.clues.some((c) => c.at.lat === spot.lat)) throw new Error(`${p.name} is told a spot`);
  }
  for (const c of view.game.claims) if (![c.by, c.id, c.judge].includes(p.id)) throw new Error('a claim went to someone else');
}

/** Nor do they hear of what the others are up to. */
function overhears(game: Game, p: Player, e: GameEvent) {
  const mine = game.side(p), runner = mine === 'runner';
  const from = 'id' in e && e.id ? game.player(e.id) : null;
  const wrong = () => { throw new Error(`${p.name}, a ${mine}, hears ${JSON.stringify(e)}`); };
  if (e.kind === 'said' || e.kind === 'marked') if (from && (game.side(from) !== mine || (game.d.settings.teams && from.team !== p.team))) wrong();
  if (e.kind === 'looted' && (e.side === 'runners') !== runner && (e.id || e.what)) wrong();
  if ((e.kind === 'taken' && e.id && !runner) || (e.kind === 'vip' && !runner && !isReferee(p, game.d.phase))) wrong();
  if (e.kind === 'freed' && e.by && !runner) wrong();
  if (e.kind === 'found' && runner && e.id !== p.id) wrong();
  if ((e.kind === 'clue' && (runner || !game.tookPart(p))) || (e.kind === 'asked' && !runner)) wrong();
  if (e.kind === 'freeing' && (!runner || (e.by && e.id === p.id))) wrong();
  if (e.kind === 'squeak' && e.loud && !runner) wrong();
  if ((e.kind === 'claimed' && e.id !== p.id) || (e.kind === 'asks' && game.d.hostId !== p.id)) wrong();
  if ((e.kind === 'unsure' && ![e.id, e.by, e.judge].includes(p.id)) || (e.kind === 'cleared' && ![e.id, e.by].includes(p.id))) wrong();
}

/** What is left to look back on. */
function afterwards(game: Game) {
  const { d } = game, long = d.endedAt - d.startedAt;
  // By the clock on the wall.
  const log = game.log(), out = (at: number) => at < d.startedAt || at > d.endedAt;
  numbers([log, game.freed(), game.late(), game.turns()]);
  log.forEach((e, i) => {
    if (out(e.at)) throw new Error(`${JSON.stringify(e)} in a game of ${long}`);
    if (i && log[i - 1].at > e.at) throw new Error(`${JSON.stringify(log[i - 1])} comes before ${JSON.stringify(e)}`);
  });
  for (const f of game.freed()) if (out(f.at) || out(f.until) || f.until < f.at) throw new Error(`set free: ${JSON.stringify(f)} in a game of ${long}`);
  for (const t of game.turns()) if (out(t.at)) throw new Error(`${JSON.stringify(t)} in a game of ${long}`);
  for (const p of d.players) if (p.it && (p.it.since !== null || p.it.time < 0 || p.it.time > long)) throw new Error(`${p.name} was it for ${JSON.stringify(p.it)} in a game of ${long}`);
  for (const at of Object.values(game.late())) if (out(at)) throw new Error(`late by ${at} in a game of ${long}`);
}

/** The game makes sense. */
function sense(game: Game, now: number) {
  const { d } = game;
  numbers(d);
  // With every phone off nobody can be, and a latecomer never is while the game is on.
  const here = d.players.filter((p) => p.online && !p.bot && (!game.running || game.insider(p)));
  const host = game.player(d.hostId);
  if (here.length && (!host || host.left || host.bot)) throw new Error('nobody is the host');
  if (new Set(d.players.filter((p) => !p.left).map((p) => p.name.toLowerCase())).size < d.players.filter((p) => !p.left).length) throw new Error('two people with one name');
  for (const p of d.players) {
    if (p.wait && (p.role !== 'out' || !rescueOn(d.settings) || !game.running)) throw new Error(`${p.name} waits, and should not`);
    if (p.role === 'runner' && game.running && !/^\d{4}$/.test(p.tag)) throw new Error(`the runner ${p.name} has the code "${p.tag}"`);
    if (p.role !== 'runner' && p.tag && !(p.wait && d.settings.indoors)) throw new Error(`${p.name} has a code, and is no runner`);
    if (p.role === 'runner' && p.caughtAt !== null) throw new Error(`${p.name} is caught and free`);
    if (p.left && game.running && p.role !== 'out') throw new Error(`${p.name} left and still plays`);
    if (p.points < 0 || p.catches < 0 || p.distance < 0) throw new Error(`${p.name} has less than nothing`);
    if (Object.values(p.powerups).some((n) => n < 0 || !Number.isInteger(n))) throw new Error(`${p.name} has power-ups ${JSON.stringify(p.powerups)}`);
  }
  const { indoors, play, swap } = d.settings;
  if (play !== 'hide' && !indoors) throw new Error(`${play} outside`);
  if (!!d.winners !== (d.phase === 'ended' && (play === 'tag' || play === 'sardines'))) throw new Error(`${d.phase}, and the winners are ${d.winners}`);
  if (d.swapAt && (!swap || d.phase !== 'active' || d.swapAt > d.endsAt)) throw new Error(`sides change at ${d.swapAt - d.startedAt}`);
  if (indoors && (d.plan || game.tracks.length || d.players.some((p) => p.fix || p.pings.length || p.lost || p.exposed || p.stay || p.lingers))) throw new Error('somebody has a place in a game indoors');
  if (game.running) {
    const count = (role: string) => d.players.filter((p) => p.role === role).length;
    if (!count('hunter') || !count('runner')) throw new Error('nobody is left on one side');
    if (play === 'tag' && d.players.some((p) => game.tookPart(p) && !p.it)) throw new Error('nobody counts how long someone was it');
    if ((play === 'tag' || play === 'sardines') && d.players.some((p) => p.role === 'out' && p.caughtHow === 'tag')) throw new Error(`out in ${play}`);
    d.plan?.windows.forEach((w, i, all) => {
      if (!(w.reveal < w.start && w.start < w.end && w.end < d.endsAt) || (i && Math.abs(w.reveal - all[i - 1].end) > 1)) throw new Error(`the zone shrinks at ${JSON.stringify(w)}, in a game until ${d.endsAt}`);
    });
    const spots = d.objectives?.open ?? [];
    if (d.objectives && !spots.length) throw new Error('there are objectives left, and none to go to');
    // To the nearest metre, because they are rounded.
    for (const a of spots) for (const b of spots) if (a !== b && distance(a, b) < 2 * OBJECTIVE_RANGE - 1) throw new Error(`two objectives ${distance(a, b)} m apart`);
    if (!vipOn(d.settings) && d.vip) throw new Error('a VIP in a game without one');
    if (d.vip && game.player(d.vip)?.role !== 'runner') throw new Error('the VIP is not running');
    for (const c of d.claims) {
      if (game.player(c.id)?.role !== 'runner' || game.player(c.by)?.role !== 'hunter') throw new Error('a claim between people who are not hunter and runner');
      if (!d.pause && now > c.until + 6000) throw new Error('a claim nobody settles');
    }
    if (infectionOn(d.settings) && d.players.some((p) => p.role === 'out' && p.caughtHow === 'tag' && !p.left && !d.log.some((e) => e.kind === 'side' && e.id === p.id))) throw new Error('caught, and not a hunter');
  } else if (d.pause || d.claims.length) throw new Error('something is left of the last round');
  if ((d.phase === 'ended') !== !!d.winner) throw new Error(`${d.phase}, and the winner is ${d.winner}`);
  for (const p of d.players) if (p.lingers && (!d.settings.linger || d.phase !== 'active' || p.role !== 'runner' || !p.stay?.told)) throw new Error(`${p.name}, a ${p.role}, lingers`);
  const wake = game.nextWake(now, false);
  if (!(wake > now)) throw new Error(`wakes at ${wake - now}`);
}

function play(seed: number) {
  const d = dice(seed);
  let now = START + d.upTo(1e9);
  let game = new Game(Game.create('BCDFG', 'the-host-key', d.chance(0.15), now), d.next);
  const far = 60 + d.upTo(400);
  const near = () => offset(CENTER, d.next() * far * 1.3, d.next() * 360);
  const done: string[] = [];

  const act = (p: Player, m: ClientMsg) => {
    done.push(`${Math.round((now - START) / 1000) % 1e6} ${p.name} ${JSON.stringify(m)?.slice(0, 160)}`);
    try {
      game.handle(p.id, m, now);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
    }
    hear();
    for (const { to, line } of game.post.splice(0)) {
      const from = game.player(line.from), q = game.player(to);
      if (line.to === 'team' && from && q && game.running && game.side(from) !== game.side(q)) throw new Error(`${q.name} reads what ${from.name} wrote to the other side`);
      if (line.to === 'team' && q && game.running && isReferee(q, game.d.phase)) throw new Error(`the referee ${q.name} reads what was written to one side`);
    }
  };
  /** Checked at once, because a moment later somebody may have changed sides. */
  const hear = () => {
    const news = game.outbox.splice(0);
    const moved = new Set(news.flatMap(({ event: e }) => (e.kind === 'caught' ? [e.id] : e.kind === 'it' || e.kind === 'spotted' ? [e.id, e.by] : e.kind === 'swapped' ? [e.hunter, e.runner] : [])));
    const all = news.some(({ event }) => event.kind === 'sides');
    for (const { to, event } of news) {
      const p = game.player(to);
      numbers(event);
      if (p && game.running && !all && !moved.has(to)) overhears(game, p, event);
    }
  };
  /** Without signal they stood somewhere for a while, and quite likely at a spot that is worth it. */
  const away = (p: Player) => {
    const spots = [...(game.d.objectives?.open ?? []), ...game.d.players.flatMap((q) => q.wait?.spot ?? [])];
    const spot = spots.length && d.chance(0.7) ? d.pick(spots) : near();
    const from = now - d.upTo(200) * 1000;
    const steps = Array.from({ length: d.upTo(30) }, (_, i) => [from + i * 5000, ...Object.values(offset(spot, d.next(), d.next() * 360))] as [number, number, number]);
    done.push(`${Math.round((now - START) / 1000) % 1e6} ${p.name} was away, and took ${steps.length} steps`);
    game.fillIn(p.id, d.chance(0.05) ? (junk(d) as never) : steps, now);
    hear();
  };
  const people = () => game.d.players.filter((p) => !p.bot && !p.left);
  const check = () => {
    sense(game, now);
    for (const p of people()) {
      const view = game.viewFor(p, now);
      numbers(view);
      secrets(game, p, view);
    }
    game.tracks = [];
  };
  /** The server went to sleep, or a new version of it took over. Nobody may notice. */
  const restart = () => {
    const was = JSON.stringify(people().map((p) => game.viewFor(p, now)));
    game = new Game(JSON.parse(JSON.stringify(game.d)), d.next);
    expect(JSON.stringify(people().map((p) => game.viewFor(p, now)))).toBe(was);
  };

  try {
    const names = ['Ada', 'Bob', 'Cat', 'Dan', 'Eve', 'Fay', 'Gus', 'Hal'].slice(0, 2 + d.upTo(7));
    names.forEach((name, i) => {
      const p = game.join(name, i ? undefined : 'the-host-key', now);
      game.setOnline(p.id, true, now);
    });
    for (let round = 0; round < 2; round++) {
      if (game.d.phase !== 'lobby' || people().length < 2) break;
      const host = () => game.player(game.d.hostId)!;
      act(host(), { t: 'zone', zone: { type: 'circle', center: CENTER, radius: far } });
      act(host(), { t: 'settings', patch: rules(d) });
      for (const p of people()) {
        if (d.chance(0.3)) act(host(), { t: 'pin', id: p.id, pin: d.pick(['auto', 'hunter', 'runner', 'referee']) });
        if (d.chance(0.5)) act(p, { t: 'team', id: p.id, team: d.upTo(4) });
        if (d.chance(0.6)) act(p, { t: 'witness', on: true });
      }
      if (d.chance(0.5)) act(host(), { t: 'shuffle' });
      act(host(), { t: 'start' });
      check();
      if (!game.running) break;

      for (let i = 0; i < 700 && game.running; i++) {
        now += 1000 * (d.chance(0.05) ? 1 + d.upTo(90) : 1);
        for (const p of people()) {
          if (!p.online) {
            if (d.chance(0.05)) game.setOnline(p.id, true, now);
            // A letter gets through now and then, with where they have been and what they did meanwhile.
            else if (!d.chance(0.1)) continue;
            away(p);
            if (!p.online) {
              if (d.chance(0.5) && game.player(p.id)) act(p, Object.assign(move(d, game, p, near), { when: now - d.upTo(90) * 1000 }));
              continue;
            }
          }
          if (d.chance(0.004)) game.setOnline(p.id, false, now);
          // Hunters go for a runner, runners go anywhere, and every now and then somebody jumps.
          const prey = p.role === 'hunter' ? game.d.players.find((q) => q.role === 'runner' && q.fix) : undefined;
          const from = p.fix ?? near(), to = prey?.fix ?? near();
          const spot = d.chance(0.02) ? near() : distance(from, to) < 4 ? to : { lat: from.lat + (to.lat - from.lat) * 0.1 * d.next(), lng: from.lng + (to.lng - from.lng) * 0.1 * d.next() };
          // Always a little to the side, so that no two people are ever at one point.
          if (d.chance(0.7)) act(p, { t: 'loc', ...offset(spot, 0.3 + d.next(), d.next() * 360), acc: 3 + d.upTo(40) });
          if (d.chance(0.12) && game.player(p.id)) act(p, move(d, game, p, near));
        }
        if (d.chance(0.003) && game.d.players.length < 12) game.setOnline(game.join(d.pick(['Ivy', 'Jon', 'Bob']), undefined, now).id, true, now);
        // Somebody's phone dies, and they are back on another one.
        if (d.chance(0.006) && game.d.players.length < 12) {
          const gone = d.pick(people());
          game.setOnline(gone.id, false, now);
          game.setOnline(game.join(gone.name, undefined, now).id, true, now);
        }
        if (new Set(game.d.players.map((p) => p.beacon || p.id)).size < game.d.players.length) throw new Error('two phones sound the same');
        game.returned = [];
        game.advance(now);
        hear();
        check();
        if (d.chance(0.01)) restart();
      }

      // Everyone puts their phone away. It has to end all the same.
      for (let i = 0; i < 1500 && game.running; i++) game.advance((now += 5000));
      if (game.running) throw new Error('it never ends');
      afterwards(game);
      check();
      restart();
      if (people().length) game.setOnline(host().id, true, now);
      if (people().length) act(host(), { t: 'again' });
      check();
      if ((game.d.phase as string) !== 'lobby') break;
      for (const p of game.d.players) {
        if (p.caughtAt !== null || p.pings.length || p.wait || p.mark || p.tag || p.exposed || p.stay || p.lingers || p.grab || p.it || p.spare || p.thaw || p.warmth || p.hunted || p.role !== 'runner') throw new Error(`${p.name} brings something along from the last round`);
      }
    }
  } catch (e) {
    throw new Error(`Game ${seed}: ${(e as Error).message}\nRules: ${JSON.stringify(game.d.settings)}\n${done.slice(-14).join('\n')}\n${(e as Error).stack?.split('\n').slice(1, 6).join('\n')}`);
  }
}

describe('random games', () => {
  it(`make sense and give nothing away, ${GAMES} times`, () => {
    // All of them, because one thing that is wrong often shows in more than one way.
    const wrong: string[] = [];
    for (let i = 0; i < GAMES; i++) {
      try {
        play(FROM + i);
      } catch (e) {
        wrong.push((e as Error).message);
      }
    }
    if (wrong.length) throw new Error(`${wrong.length} of ${GAMES} went wrong.\n${wrong[0]}\n\n${wrong.slice(1, 30).map((w) => w.split('\n')[0]).join('\n')}`);
  }, 60_000 + GAMES * 1000);
});
