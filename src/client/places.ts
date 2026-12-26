import type { LatLng } from '../shared/geo';
import type { Place } from '../shared/protocol';
import { SERVER } from './platform';

/** Favours places near the middle of the map, rounded so it does not say where anyone is. */
export async function findPlaces(query: string, near: LatLng, signal: AbortSignal): Promise<Place[]> {
  const params = new URLSearchParams({ q: query, lat: near.lat.toFixed(1), lng: near.lng.toFixed(1) });
  const res = await fetch(`${SERVER}/api/places?${params}`, { signal });
  if (!res.ok) throw new Error(`Search returned ${res.status}`);
  return ((await res.json()) as { places: Place[] }).places;
}
