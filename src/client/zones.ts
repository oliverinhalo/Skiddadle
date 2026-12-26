import { type LatLng, distance, distanceToRing, toXY } from '../shared/geo';
import type { Settings } from '../shared/settings';
import { type Zone, checkZone, insideBase, zoneArea, zoneCenter } from '../shared/zone';
import { store } from './platform';

/**
 * Zones this phone has started games with, newest first, and the rules of the last one.
 * All of it stays on this phone until the host picks a zone again.
 */
export interface SavedZone {
  zone: Zone;
  /** From the place search, or typed in. */
  name?: string;
}
/** A name, the spot it belongs to, and how far from there it still fits. */
export type Named = LatLng & { name: string; reach: number };

const MOST = 8;
export const ZONE_NAME_LENGTH = 40;

/** How far across, or for a shape, how far across a circle of the same size is. */
export const zoneWidth = (z: Zone) => (z.type === 'circle' ? z.radius * 2 : 2 * Math.sqrt(zoneArea(z) / Math.PI));

/** How far to walk to the edge. Nothing for someone who is inside. */
export function wayToZone(z: Zone, from: LatLng): number {
  if (insideBase(z, from)) return 0;
  return z.type === 'circle' ? distance(from, z.center) - z.radius : distanceToRing({ x: 0, y: 0 }, z.points.map((p) => toXY(p, from)));
}

/** The middle of the box around a zone. Unlike zoneCenter, it hardly moves when one corner does. */
function middle(z: Zone): LatLng {
  if (z.type === 'circle') return z.center;
  const between = (all: number[]) => (Math.min(...all) + Math.max(...all)) / 2;
  return { lat: between(z.points.map((p) => p.lat)), lng: between(z.points.map((p) => p.lng)) };
}

/** Whether two zones are the same place as far as people care: both within a tenth of their size. */
export function sameZone(a: Zone, b: Zone): boolean {
  const [wa, wb] = [zoneWidth(a), zoneWidth(b)];
  const close = Math.min(wa, wb) / 10;
  return a.type === b.type && Math.abs(wa - wb) <= close && distance(middle(a), middle(b)) <= close;
}

const tidyName = (name: unknown) => (typeof name === 'string' && name.trim().slice(0, ZONE_NAME_LENGTH).trim()) || undefined;

/** Whatever is on the phone may be old, or broken, so only what still makes a zone is let in. */
function read(entry: unknown): SavedZone[] {
  const { zone, name } = (entry ?? {}) as { zone?: unknown; name?: unknown };
  const checked = checkZone(zone);
  return typeof checked === 'string' ? [] : [{ zone: checked, name: tidyName(name) }];
}

export function savedZones(): SavedZone[] {
  const kept = store.get<unknown>('zones', null);
  // Phones that played before there was a list still know their last zone.
  return (Array.isArray(kept) ? kept : [store.get<unknown>('setup', null)]).flatMap((entry) => read(entry)).slice(0, MOST);
}

function save(zones: SavedZone[]): SavedZone[] {
  const kept = zones.slice(0, MOST);
  store.set('zones', kept);
  return kept;
}

/** Keeps the place the host searched for, so that the zone can carry its name once it has been played. */
export const notePlace = (place: Named | null) => store.set('place', place);

/** What a zone should be called, if anything has given it a name: a zone like it, or the searched place it is in or around. */
export function nameFor(zone: Zone): Named | null {
  const known = savedZones().find((s) => sameZone(s.zone, zone))?.name;
  if (known) return { name: known, ...zoneCenter(zone), reach: 0 };
  const place = store.get<Partial<Named> | null>('place', null);
  const name = tidyName(place?.name);
  if (!name || !Number.isFinite(place?.lat) || !Number.isFinite(place?.lng)) return null;
  const at = { lat: place!.lat!, lng: place!.lng! };
  const reach = Number(place!.reach) || 0;
  return insideBase(zone, at) || distance(zoneCenter(zone), at) <= reach ? { name, ...at, reach } : null;
}

/** Called when a real game starts. */
export function rememberGame(zone: Zone, settings: Settings) {
  const name = nameFor(zone)?.name;
  save([{ zone, name }, ...savedZones().filter((s) => !sameZone(s.zone, zone))]);
  store.set('setup', { zone, settings });
  notePlace(null);
}

/** The last game started from this phone, with the zone under the name it has in the list. */
export function lastGame(): (SavedZone & { settings: Settings }) | null {
  const last = store.get<{ settings?: Settings } | null>('setup', null);
  const [found] = read(last);
  if (!found || !last?.settings?.duration) return null;
  return { zone: found.zone, name: savedZones().find((s) => sameZone(s.zone, found.zone))?.name, settings: last.settings };
}

export const renameZone = (zone: Zone, name: string) =>
  save(savedZones().map((s) => (sameZone(s.zone, zone) ? { zone: s.zone, name: tidyName(name) } : s)));

/** Gone means gone: the lobby does not offer it as the last game either. */
export function forgetZone(zone: Zone): SavedZone[] {
  const kept = savedZones().filter((s) => !sameZone(s.zone, zone));
  const last = lastGame();
  if (last && sameZone(last.zone, zone)) store.set('setup', null);
  return save(kept);
}
