import { type LatLng, distance } from '../shared/geo';
import type { Place } from '../shared/protocol';

const LIMIT = 5;
const PATIENCE = 4000;
/** Places hardly move, and both services are run for free, so ask them once. */
const KEEP = 7 * 24 * 3600;

type Fetch = typeof fetch;

/** Finds places in OpenStreetMap. Two independent services, as either can be down. */
export async function findPlaces(query: string, near: LatLng | null, get: Fetch = fetch): Promise<Place[] | null> {
  for (const search of [photon, nominatim]) {
    try {
      return await search(query, near, get);
    } catch {
      // Try the next one.
    }
  }
  return null;
}

async function ask(get: Fetch, url: string): Promise<unknown> {
  const res = await get(url, {
    headers: { 'user-agent': 'hide-and-seek-game/1.0', accept: 'application/json' },
    signal: AbortSignal.timeout(PATIENCE),
    cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': KEEP, '300-599': 0 } },
  } as RequestInit);
  if (!res.ok) throw new Error(`Search returned ${res.status}`);
  return res.json();
}

interface Feature {
  properties: Partial<Record<'name' | 'street' | 'housenumber' | 'district' | 'city' | 'state' | 'country', string>> & {
    /** west, north, east, south */
    extent?: [number, number, number, number];
  };
  geometry: { coordinates: [number, number] };
}

async function photon(q: string, near: LatLng | null, get: Fetch): Promise<Place[]> {
  const params = new URLSearchParams({ q, limit: String(LIMIT) });
  if (near) {
    params.set('lat', near.lat.toFixed(1));
    params.set('lon', near.lng.toFixed(1));
  }
  const { features } = (await ask(get, `https://photon.komoot.io/api/?${params}`)) as { features: Feature[] };
  return features.map(({ properties: p, geometry }) => {
    const [lng, lat] = geometry.coordinates;
    const street = [p.housenumber, p.street].filter(Boolean).join(' ');
    const name = p.name ?? (street || p.city || 'Unnamed place');
    const where = [p.name && street, p.district, p.city, p.state, p.country];
    const e = p.extent;
    return place(name, where, { lat, lng }, e ? { w: e[0], n: e[1], e: e[2], s: e[3] } : null);
  });
}

interface Hit {
  name?: string;
  display_name: string;
  lat: string;
  lon: string;
  /** south, north, west, east */
  boundingbox?: [string, string, string, string];
}

async function nominatim(q: string, near: LatLng | null, get: Fetch): Promise<Place[]> {
  const params = new URLSearchParams({ q, format: 'jsonv2', limit: String(LIMIT) });
  if (near) {
    const [lat, lng] = [Number(near.lat.toFixed(1)), Number(near.lng.toFixed(1))];
    params.set('viewbox', [lng - 0.5, lat + 0.5, lng + 0.5, lat - 0.5].join(','));
  }
  const hits = (await ask(get, `https://nominatim.openstreetmap.org/search?${params}`)) as Hit[];
  return hits.map((h) => {
    const parts = h.display_name.split(', ');
    const box = h.boundingbox?.map(Number);
    return place(
      h.name || parts[0],
      parts.slice(1),
      { lat: Number(h.lat), lng: Number(h.lon) },
      box ? { s: box[0], n: box[1], w: box[2], e: box[3] } : null,
    );
  });
}

function place(
  name: string,
  where: (string | undefined)[],
  at: LatLng,
  box: { n: number; s: number; w: number; e: number } | null,
): Place {
  const about = [...new Set(where)].filter((s) => s && s !== name).slice(0, 3).join(', ');
  if (!box) return { name, where: about, ...at, radius: null };
  const mid = { lat: (box.n + box.s) / 2, lng: (box.w + box.e) / 2 };
  const wide = distance({ lat: mid.lat, lng: box.w }, { lat: mid.lat, lng: box.e });
  const tall = distance({ lat: box.n, lng: mid.lng }, { lat: box.s, lng: mid.lng });
  return { name, where: about, ...mid, radius: Math.round((wide + tall) / 4) };
}
