import {
  type LatLng,
  type XY,
  circleRing,
  clipByConvex,
  crosses,
  distance,
  distanceToRing,
  fromXY,
  innerPoint,
  lerpLatLng,
  offset,
  pointInPolygon,
  ringArea,
  selfIntersects,
  sidesOf,
  toXY,
} from './geo';

/** What the host draws. */
export type Zone = (
  | { type: 'circle'; center: LatLng; radius: number }
  | { type: 'polygon'; points: LatLng[] }
) & {
  /** Areas where nobody may go, such as a pond or a road. Being in one is the same as being outside the zone. */
  off?: LatLng[][];
  /** Where the host wants the last circle. Left out, nobody is told where that will be. */
  end?: LatLng;
};

export interface Circle {
  c: LatLng;
  r: number;
}

/**
 * The live play area is always `base ∩ circle`. Shrinking only ever moves the
 * circle, so the play area can never leave what the host drew, whatever its shape.
 */
export interface ZoneState {
  base: Zone;
  from: Circle;
  to: Circle;
  /** Server time the circle starts and stops closing from `from` to `to`. */
  start: number;
  end: number;
  stage: number;
  stages: number;
}

export interface ZonePlan {
  base: Zone;
  circles: Circle[];
  /** One entry per shrink; stage i closes circles[i] to circles[i + 1]. */
  windows: { reveal: number; start: number; end: number }[];
}

export const ZONE_LIMITS = { minRadius: 30, maxRadius: 10_000, minArea: 2000, maxPoints: 40 };
export const OFF_LIMITS = { most: 5, maxPoints: 12, minArea: 50 };
/** Free ground this many metres all round is room for people to stand in. */
const ROOM = 10;

export function zoneCenter(z: Zone): LatLng {
  if (z.type === 'circle') return z.center;
  const origin = z.points[0];
  return fromXY(innerPoint(z.points.map((p) => toXY(p, origin))), origin);
}

export function zoneArea(z: Zone): number {
  if (z.type === 'circle') return Math.PI * z.radius ** 2;
  return ringArea(z.points.map((p) => toXY(p, z.points[0])));
}

/** Radius of the last circle, once the zone has finished shrinking. */
export function finalRadius(z: Zone, finalPct: number): number {
  return Math.max(15, (Math.sqrt(zoneArea(z) / Math.PI) * finalPct) / 100);
}

const validPoint = (p: unknown): p is LatLng => {
  const q = p as LatLng | null;
  return (
    !!q && Number.isFinite(q.lat) && Number.isFinite(q.lng) &&
    Math.abs(q.lat) <= 85 && Math.abs(q.lng) <= 180
  );
};

/** Returns a clean copy of the zone, or a message saying what is wrong with it. */
export function checkZone(input: unknown): Zone | string {
  const zone = checkShape(input);
  if (typeof zone === 'string') return zone;
  const off = checkOff(zone, (input as Zone).off);
  if (typeof off === 'string') return off;
  const all: Zone = off.length ? { ...zone, off } : zone;
  if (off.length && !enoughLeft(all)) return 'That leaves too little room to play in. Make an area smaller, or the zone bigger.';
  const { end } = input as Zone;
  if (end === undefined || end === null) return all;
  if (!validPoint(end)) return 'That zone is not valid.';
  // The zone may have been moved away from it since.
  return insideBase(zone, end) ? { ...all, end: { lat: fine(end.lat), lng: fine(end.lng) } } : all;
}

function checkShape(input: unknown): Zone | string {
  const z = input as Zone | null;
  if (z?.type === 'circle') {
    if (!validPoint(z.center) || !Number.isFinite(z.radius)) return 'That zone is not valid.';
    const radius = Math.min(ZONE_LIMITS.maxRadius, Math.max(ZONE_LIMITS.minRadius, z.radius));
    return { type: 'circle', center: { lat: z.center.lat, lng: z.center.lng }, radius };
  }
  if (z?.type === 'polygon' && Array.isArray(z.points)) {
    if (z.points.length < 3) return 'Add at least 3 corners.';
    if (z.points.length > ZONE_LIMITS.maxPoints) return `Use at most ${ZONE_LIMITS.maxPoints} corners.`;
    if (!z.points.every(validPoint)) return 'That zone is not valid.';
    const points = z.points.map(({ lat, lng }) => ({ lat, lng }));
    const ring = points.map((p) => toXY(p, points[0]));
    if (selfIntersects(ring)) return 'The edges cross. Move or undo a corner.';
    if (ringArea(ring) < ZONE_LIMITS.minArea) return 'That zone is too small to play in.';
    if (points.some((p) => distance(p, points[0]) > 2 * ZONE_LIMITS.maxRadius)) return 'That zone is too big.';
    return { type: 'polygon', points };
  }
  return 'That zone is not valid.';
}

/** To about a tenth of a metre, because every phone is sent these with every change. */
const fine = (n: number) => Math.round(n * 1e6) / 1e6;

function checkOff(z: Zone, input: unknown): LatLng[][] | string {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) return 'That zone is not valid.';
  if (input.length > OFF_LIMITS.most) return `Mark at most ${OFF_LIMITS.most} areas off limits.`;
  const off: LatLng[][] = [];
  const middle = input.length ? zoneCenter(z) : null;
  for (const area of input) {
    if (!Array.isArray(area)) return 'That zone is not valid.';
    if (area.length < 3) return 'Give each area at least 3 corners.';
    if (area.length > OFF_LIMITS.maxPoints) return `Use at most ${OFF_LIMITS.maxPoints} corners for an area.`;
    if (!area.every(validPoint)) return 'That zone is not valid.';
    const points = area.map(({ lat, lng }) => ({ lat: fine(lat), lng: fine(lng) }));
    const ring = points.map((p) => toXY(p, points[0]));
    if (selfIntersects(ring)) return 'The edges of an area cross. Move or undo a corner.';
    if (ringArea(ring) < OFF_LIMITS.minArea) return 'That area is too small to mark.';
    if (points.some((p) => distance(p, middle!) > 4 * ZONE_LIMITS.maxRadius)) return 'That area is too big.';
    if (!overlaps(z, points)) return 'That area is outside the zone already.';
    off.push(points);
  }
  return off;
}

/** Whether any of an area is inside the zone. */
export function overlaps(z: Zone, area: LatLng[]): boolean {
  if (z.type === 'circle') return depth(area, z.center) > -z.radius;
  if (area.some((p) => depth(z.points, p) > 0) || z.points.some((p) => depth(area, p) > 0)) return true;
  const [mine, theirs] = [z.points, area].map((ring) => sidesOf(ring.map((p) => toXY(p, area[0]))));
  return mine.some((s) => theirs.some((t) => crosses(s.a, s.b, t.a, t.b)));
}

const here: XY = { x: 0, y: 0 };
/** Metres to the edge of a ring: positive inside, negative outside. */
const inner = (ring: XY[], p: XY) => (pointInPolygon(p, ring) ? 1 : -1) * distanceToRing(p, ring);
const depth = (points: LatLng[], p: LatLng) => inner(points.map((q) => toXY(q, p)), here);

/** Inside what the host drew, whether or not that part of it is off limits. */
export function insideBase(z: Zone, p: LatLng): boolean {
  if (z.type === 'circle') return distance(p, z.center) <= z.radius;
  return pointInPolygon(here, z.points.map((q) => toXY(q, p)));
}

/** Metres to the nearest area that is off limits, negative inside one. */
export const offDistance = (z: Zone, p: LatLng) => (z.off ? -Math.max(...z.off.map((area) => depth(area, p))) : Infinity);

/** Inside the zone and out of every area that is off limits, by at least this many metres. */
export const inPlay = (z: Zone, p: LatLng, room = 0) => insideBase(z, p) && offDistance(z, p) >= room;

/** The first circle, which goes round all of it. */
function whole(z: Zone): Circle {
  const c = zoneCenter(z);
  return { c, r: z.type === 'circle' ? z.radius : Math.max(...z.points.map((p) => distance(p, c))) };
}

/**
 * Metres to the edge of the zone, and to the nearest area, from any spot given as metres from `mid`.
 * All laid out flat first, because it gets asked about thousands of spots at a time.
 */
function lieOf(z: Zone, mid: LatLng) {
  const flat = (points: LatLng[]) => points.map((p) => toXY(p, mid));
  const off = (z.off ?? []).map(flat);
  const c = z.type === 'circle' ? toXY(z.center, mid) : here;
  const ring = z.type === 'circle' ? [] : flat(z.points);
  return {
    edge: (p: XY) => (z.type === 'circle' ? z.radius - Math.hypot(p.x - c.x, p.y - c.y) : inner(ring, p)),
    off: (p: XY) => -Math.max(-Infinity, ...off.map((area) => inner(area, p))),
  };
}

/**
 * The spot in a circle with the most free ground round it, by coarse-to-fine grid search, and how many metres that is.
 * Stops at the first that is `enough`.
 */
export function roomiest(z: Zone, k: Circle, enough = Infinity): { at: LatLng; room: number } {
  const lie = lieOf(z, k.c);
  const roomAt = (p: XY) => Math.min(k.r - Math.hypot(p.x, p.y), lie.edge(p), lie.off(p));
  let best = here;
  let room = roomAt(here);
  let w = k.r;
  for (let pass = 0; pass < 4 && room < enough; pass++) {
    const mid = best;
    const n = pass ? 8 : 20;
    for (let i = -n; i <= n; i++) {
      for (let j = -n; j <= n; j++) {
        const p = { x: mid.x + (i / n) * w, y: mid.y + (j / n) * w };
        const there = roomAt(p);
        if (there <= room) continue;
        best = p;
        room = there;
      }
    }
    w /= pass ? 4 : 10;
  }
  return { at: fromXY(best, k.c), room };
}

/** How much of the zone in a circle is not off limits, from 0 to 1. */
function freeShare(z: Zone, k: Circle, tries: number): number {
  const lie = lieOf(z, k.c);
  let all = 0, free = 0;
  for (let i = 0; i < tries; i++) {
    // Spread evenly, like the seeds of a sunflower.
    const [r, a] = [k.r * Math.sqrt((i + 0.5) / tries), i * 2.399963];
    const p = { x: r * Math.cos(a), y: r * Math.sin(a) };
    if (lie.edge(p) < 0) continue;
    all++;
    if (lie.off(p) >= 0) free++;
  }
  return free / Math.max(1, all);
}

function enoughLeft(z: Zone): boolean {
  const all = whole(z);
  return roomiest(z, all, ROOM).room >= ROOM && zoneArea(z) * freeShare(z, all, 600) >= ZONE_LIMITS.minArea;
}

/**
 * Where the last circle goes when parts of the zone are off limits, so that there is always room to stand in it.
 * As near the middle as will do, or anywhere that will do if `random` is given.
 */
export function lastMiddle(z: Zone, r: number, random?: () => number): LatLng {
  const all = whole(z);
  if (z.end) return nearestEnd(z, r, all, z.end) ?? lastMiddle({ ...z, end: undefined }, r);
  if (!z.off) return all.c;
  // The circles nest, so this is as far as the last one can get.
  const slack = Math.max(0, all.r - r);
  const ring = (i: number) => Array.from({ length: 24 }, (_, a) => offset(all.c, (slack * i) / 20, a * 15));
  const tries = random
    ? Array.from({ length: 60 }, () => offset(all.c, Math.sqrt(random()) * slack * 0.85, random() * 360))
    : [all.c, ...Array.from({ length: 20 }, (_, i) => ring(i + 1)).flat()];
  const found = tries.find(fitForEnd(z, r, all));
  if (found) return found;
  // Round the widest open spot, or as close to that as nesting allows, which still leaves all of the spot inside.
  const { at } = roomiest(z, all);
  return lerpLatLng(all.c, at, Math.min(1, slack / Math.max(1, distance(all.c, at))));
}

/** Whether the last circle can go round a spot: room to stand there, and most of what is round it not off limits. */
function fitForEnd(z: Zone, r: number, all: Circle): (c: LatLng) => boolean {
  const lie = lieOf(z, all.c);
  return (c) => {
    const p = toXY(c, all.c);
    return Math.min(lie.edge(p), lie.off(p)) >= ROOM && (!z.off || freeShare(z, { c, r }, 60) >= 0.75);
  };
}

/** As near to where the host wants it as the last circle can go. */
function nearestEnd(z: Zone, r: number, all: Circle, want: LatLng): LatLng | null {
  const slack = Math.max(0, all.r - r);
  const from = lerpLatLng(all.c, want, Math.min(1, slack / Math.max(0.01, distance(all.c, want))));
  const fits = fitForEnd(z, r, all);
  if (fits(from)) return from;
  // Close together at first and wider further out, so that dragging it along an edge runs smoothly.
  for (let i = 1; i <= 60; i++) {
    for (let a = 0; a < 36; a++) {
      const at = offset(from, 2 * all.r * (i / 60) ** 2, a * 10);
      if (distance(all.c, at) <= slack && fits(at)) return at;
    }
  }
  return null;
}

/** The last circle, as far as anyone can tell before the game. Where it goes is only settled if the host has chosen that. */
export function lastCircle(z: Zone, finalPct: number): Circle {
  const r = Math.min(finalRadius(z, finalPct), whole(z).r);
  return { c: lastMiddle(z, r), r };
}

/** The nearest spot that is this far out of every area and still in the zone, or null if there is none. Where they are, if that is far enough. */
export function stepOut(z: Zone, from: LatLng, room: number, ok: (at: LatLng) => boolean = () => true): LatLng | null {
  if (offDistance(z, from) >= room) return from;
  let best: LatLng | null = null;
  let far = Infinity;
  for (const area of z.off ?? []) {
    for (const { a, b, out } of sidesOf(area.map((p) => toXY(p, from)))) {
      const [x, y] = [b.x - a.x, b.y - a.y];
      const nearest = Math.max(0, Math.min(1, -(a.x * x + a.y * y) / (x * x + y * y)));
      for (const t of [nearest, ...Array.from({ length: 21 }, (_, i) => i / 20)]) {
        // A little further than asked, so that rounding does not undo it.
        const p = { x: a.x + t * x + out.x * (room + 0.3), y: a.y + t * y + out.y * (room + 0.3) };
        const d = Math.hypot(p.x, p.y);
        if (d >= far) continue;
        const at = fromXY(p, from);
        if (!inPlay(z, at, room) || !ok(at)) continue;
        best = at;
        far = d;
      }
    }
  }
  return best;
}

export function planZone(
  base: Zone,
  startAt: number,
  endAt: number,
  opts: { stages: number; finalPct: number; wander: boolean },
  random: () => number,
): ZonePlan {
  const { c: center, r: reach } = whole(base);
  const circles: Circle[] = [{ c: center, r: reach }];
  const windows: ZonePlan['windows'] = [];
  const n = opts.stages;
  if (!n) return { base, circles, windows };

  const last = finalRadius(base, opts.finalPct);
  // With places nobody may go, or a spot the host chose, it is settled first where this ends, and every circle on the way has that one inside it.
  const least = Math.min(last, reach);
  const end = base.off || base.end ? lastMiddle(base, least, opts.wander ? random : undefined) : null;
  // The final segment has no shrink, so there is always a showdown at the smallest size.
  const segment = (endAt - startAt) / (n + 1);
  for (let i = 0; i < n; i++) {
    const prev = circles[i];
    const r = Math.min(prev.r, reach * (last / reach) ** ((i + 1) / n));
    let c = end ? lerpLatLng(prev.c, end, prev.r > least ? (prev.r - r) / (prev.r - least) : 1) : prev.c;
    if (opts.wander) {
      // Stay nested in the previous circle, and keep the centre on ground the host picked.
      for (let tries = 0; tries < 20; tries++) {
        const d = Math.sqrt(random()) * (prev.r - r) * 0.85;
        const a = random() * 2 * Math.PI;
        const next = fromXY({ x: Math.cos(a) * d, y: Math.sin(a) * d }, prev.c);
        if (insideBase(base, next) && (!end || distance(next, end) <= r - least)) {
          c = next;
          break;
        }
      }
    }
    circles.push({ c, r });
    const reveal = startAt + segment * i;
    windows.push({ reveal, start: reveal + segment * 0.55, end: reveal + segment });
  }
  return { base, circles, windows };
}

/** Only the current and next circle are ever exposed, so nobody can plan for the last one. */
/** The game ends later. What everyone has been told about the zone stays, and the shrinks after that are spread over the new time. */
export function stretchPlan(plan: ZonePlan, now: number, endAt: number, newEnd: number) {
  const coming = plan.windows.filter((w) => w.reveal > now);
  if (!coming.length) return;
  const from = coming[0].reveal;
  const later = (at: number) => from + (at - from) * ((newEnd - from) / (endAt - from));
  for (const w of coming) Object.assign(w, { reveal: later(w.reveal), start: later(w.start), end: later(w.end) });
}

export function zoneStateAt(plan: ZonePlan, now: number): ZoneState {
  const stages = plan.windows.length;
  if (!stages) {
    const only = plan.circles[0];
    return { base: plan.base, from: only, to: only, start: 0, end: 0, stage: 0, stages: 0 };
  }
  let i = 0;
  while (i < stages - 1 && now >= plan.windows[i + 1].reveal) i++;
  const w = plan.windows[i];
  return {
    base: plan.base,
    from: plan.circles[i],
    to: plan.circles[i + 1],
    start: w.start,
    end: w.end,
    stage: i + 1,
    stages,
  };
}

export function circleAt(z: ZoneState, now: number): Circle {
  if (now <= z.start) return z.from;
  if (now >= z.end) return z.to;
  const t = (now - z.start) / (z.end - z.start);
  return { c: lerpLatLng(z.from.c, z.to.c, t), r: z.from.r + (z.to.r - z.from.r) * t };
}

export function insideZone(z: ZoneState, p: LatLng, now: number): boolean {
  const k = circleAt(z, now);
  return distance(p, k.c) <= k.r && inPlay(z.base, p);
}

/** Metres to the live edge of the zone itself: positive inside, negative outside. */
export function zoneEdge(z: ZoneState, p: LatLng, now: number): number {
  const k = circleAt(z, now);
  const toCircle = k.r - distance(p, k.c);
  return z.base.type === 'circle' ? toCircle : Math.min(toCircle, depth(z.base.points, p));
}

/** Metres to the nearest edge of any kind, positive for someone in play and negative for someone who is not, and whether it is that of an area. */
export function edgeAt(z: ZoneState, p: LatLng, now: number): { metres: number; off: boolean } {
  const toEdge = zoneEdge(z, p, now);
  const toOff = offDistance(z.base, p);
  return toOff < toEdge ? { metres: toOff, off: true } : { metres: toEdge, off: false };
}
export const edgeDistance = (z: ZoneState, p: LatLng, now: number) => edgeAt(z, p, now).metres;

/** Far enough out of an area for the game to notice. */
const OUT = 3;
/** For someone the game says is not in play: whether it is somewhere off limits, and the spot to head for, unless they are out already. */
export function wayBack(z: ZoneState, p: LatLng, now: number): { off: boolean; to: LatLng | null } {
  const { metres, off } = edgeAt(z, p, now);
  const k = circleAt(z, now);
  if (!off) return { off, to: k.c };
  return { off, to: metres >= OUT ? null : stepOut(z.base, p, OUT, (at) => distance(at, k.c) <= k.r) ?? k.c };
}

/** Outline of `base ∩ circle`, for drawing. */
export function zoneRing(base: Zone, k: Circle): LatLng[] {
  const circle: XY[] = circleRing({ x: 0, y: 0 }, k.r);
  if (base.type === 'circle') return circle.map((p) => fromXY(p, k.c));
  return clipByConvex(base.points.map((p) => toXY(p, k.c)), circle).map((p) => fromXY(p, k.c));
}

export function baseRing(z: Zone): LatLng[] {
  return z.type === 'polygon'
    ? z.points
    : circleRing({ x: 0, y: 0 }, z.radius).map((p) => fromXY(p, z.center));
}
