export interface LatLng {
  lat: number;
  lng: number;
}

const EARTH = 6371008.8;
const RAD = Math.PI / 180;

/** Metres east/north of an origin. Accurate to well under a metre at game scale. */
export interface XY {
  x: number;
  y: number;
}

export function toXY(p: LatLng, origin: LatLng): XY {
  return {
    x: (p.lng - origin.lng) * RAD * EARTH * Math.cos(origin.lat * RAD),
    y: (p.lat - origin.lat) * RAD * EARTH,
  };
}

export function fromXY(p: XY, origin: LatLng): LatLng {
  return {
    lat: origin.lat + p.y / EARTH / RAD,
    lng: origin.lng + p.x / (EARTH * Math.cos(origin.lat * RAD)) / RAD,
  };
}

export function distance(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLng = (b.lng - a.lng) * RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearing(a: LatLng, b: LatLng): number {
  const { x, y } = toXY(b, a);
  return (Math.atan2(x, y) / RAD + 360) % 360;
}

export function offset(p: LatLng, metres: number, bearingDeg: number): LatLng {
  return fromXY(
    { x: Math.sin(bearingDeg * RAD) * metres, y: Math.cos(bearingDeg * RAD) * metres },
    p,
  );
}

export function lerpLatLng(a: LatLng, b: LatLng, t: number): LatLng {
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}

export function pointInPolygon(p: XY, ring: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

export function distanceToRing(p: XY, ring: XY[]): number {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j];
    const b = ring[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return best;
}

export function ringArea(ring: XY[]): number {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += ring[j].x * ring[i].y - ring[i].x * ring[j].y;
  }
  return Math.abs(sum / 2);
}

/** True when any two non-adjacent edges cross. */
export function selfIntersects(ring: XY[]): boolean {
  const cross = (o: XY, a: XY, b: XY) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      const [a, b, c, d] = [ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n]];
      if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return true;
    }
  }
  return false;
}

/** The interior point furthest from any edge, by coarse-to-fine grid search. */
export function innerPoint(ring: XY[]): XY {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of ring) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  let best: XY = ring[0];
  let bestD = -1;
  let cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  let w = (maxX - minX) / 2, h = (maxY - minY) / 2;
  for (let pass = 0; pass < 4; pass++) {
    for (let i = -10; i <= 10; i++) {
      for (let j = -10; j <= 10; j++) {
        const p = { x: cx + (i / 10) * w, y: cy + (j / 10) * h };
        if (!pointInPolygon(p, ring)) continue;
        const d = distanceToRing(p, ring);
        if (d > bestD) {
          bestD = d;
          best = p;
        }
      }
    }
    cx = best.x;
    cy = best.y;
    w /= 6;
    h /= 6;
  }
  return best;
}

/** Sutherland–Hodgman: clip any ring by a convex, counter-clockwise ring. */
export function clipByConvex(subject: XY[], clip: XY[]): XY[] {
  let out = subject;
  for (let i = 0; i < clip.length && out.length; i++) {
    const a = clip[i];
    const b = clip[(i + 1) % clip.length];
    const side = (p: XY) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    const input = out;
    out = [];
    for (let k = 0; k < input.length; k++) {
      const p = input[k];
      const q = input[(k + 1) % input.length];
      const sp = side(p);
      const sq = side(q);
      if (sp >= 0) out.push(p);
      if (sp >= 0 !== sq >= 0) {
        const t = sp / (sp - sq);
        out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      }
    }
  }
  return out;
}

export function circleRing(c: XY, r: number, n = 96): XY[] {
  return Array.from({ length: n }, (_, i) => ({
    x: c.x + Math.cos((i / n) * 2 * Math.PI) * r,
    y: c.y + Math.sin((i / n) * 2 * Math.PI) * r,
  }));
}
