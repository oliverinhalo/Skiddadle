import {
  type LatLng,
  type XY,
  circleRing,
  clipByConvex,
  distance,
  distanceToRing,
  fromXY,
  innerPoint,
  lerpLatLng,
  pointInPolygon,
  ringArea,
  selfIntersects,
  toXY,
} from './geo';

/** What the host draws. */
export type Zone =
  | { type: 'circle'; center: LatLng; radius: number }
  | { type: 'polygon'; points: LatLng[] };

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

export function insideBase(z: Zone, p: LatLng): boolean {
  if (z.type === 'circle') return distance(p, z.center) <= z.radius;
  return pointInPolygon({ x: 0, y: 0 }, z.points.map((q) => toXY(q, p)));
}

export function planZone(
  base: Zone,
  startAt: number,
  endAt: number,
  opts: { stages: number; finalPct: number; wander: boolean },
  random: () => number,
): ZonePlan {
  const center = zoneCenter(base);
  const reach =
    base.type === 'circle' ? base.radius : Math.max(...base.points.map((p) => distance(p, center)));
  const circles: Circle[] = [{ c: center, r: reach }];
  const windows: ZonePlan['windows'] = [];
  const n = opts.stages;
  if (!n) return { base, circles, windows };

  const last = finalRadius(base, opts.finalPct);
  // The final segment has no shrink, so there is always a showdown at the smallest size.
  const segment = (endAt - startAt) / (n + 1);
  for (let i = 0; i < n; i++) {
    const prev = circles[i];
    const r = Math.min(prev.r, reach * (last / reach) ** ((i + 1) / n));
    let c = prev.c;
    if (opts.wander) {
      // Stay nested in the previous circle, and keep the centre on ground the host picked.
      for (let tries = 0; tries < 20; tries++) {
        const d = Math.sqrt(random()) * (prev.r - r) * 0.85;
        const a = random() * 2 * Math.PI;
        const next = fromXY({ x: Math.cos(a) * d, y: Math.sin(a) * d }, prev.c);
        if (insideBase(base, next)) {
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
  return distance(p, k.c) <= k.r && insideBase(z.base, p);
}

/** Metres to the live edge: positive inside, negative outside. */
export function edgeDistance(z: ZoneState, p: LatLng, now: number): number {
  const k = circleAt(z, now);
  const toCircle = k.r - distance(p, k.c);
  if (z.base.type === 'circle') return toCircle;
  const ring = z.base.points.map((q) => toXY(q, p));
  const d = distanceToRing({ x: 0, y: 0 }, ring);
  return Math.min(toCircle, pointInPolygon({ x: 0, y: 0 }, ring) ? d : -d);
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
