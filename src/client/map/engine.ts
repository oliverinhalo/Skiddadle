import {
  AttributionControl,
  type CanvasSourceSpecification,
  type GeoJSONSource,
  LngLatBounds,
  Map as MapLibre,
  Marker,
  MercatorCoordinate,
  type Tile,
  type VectorTileSource,
  addProtocol,
  importScriptInWorkers,
  setWorkerUrl,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { type LatLng, distance, lerpLatLng, offset } from '../../shared/geo';
import type { Clue } from '../../shared/questions';
import { type Circle, type Zone, type ZoneState, baseRing, circleAt, zoneRing } from '../../shared/zone';
import { turnBetween, wrap } from '../heading';
import { net } from '../net';
import { initialOf } from '../ui/format';
import { aim } from './aim';
import { Keeper, type View } from './keep';
import { drew, fromKept, viaKept } from './kept';
import keptUrl from './kept.worker.js?url';
import { Mender } from './mend';
import { edges, shade } from './shade';
import type { Skin } from './skin';
import { spotImages } from './spots';
import { mapStyle } from './style';
import { DEEPEST } from './tiles';

setWorkerUrl(workerUrl);
addProtocol('kept', fromKept);
// This file is loaded while the home screen is idle. The map's other half can come then too.
void fetch(workerUrl, { priority: 'low' }).catch(() => {});

export interface Pip extends LatLng {
  id: string;
  kind: 'me' | 'hunter' | 'runner' | 'ping' | 'drop' | 'mark' | 'control' | 'waiting' | 'start';
  /** Colour of the player the pip belongs to. */
  side: 'hunter' | 'runner';
  label?: string;
  note?: string;
  acc?: number;
  heading?: number | null;
  /** 1 is fresh, 0 is as old as it gets. */
  fresh?: number;
  exposed?: boolean;
  /** What the flashing of someone exposed means, for those who cannot see it. */
  why?: string;
  /** Changes whenever the pip should pulse again. */
  pulse?: number;
  /** For an objective: its number, and how much of it has been done, from 0 to 1. Someone waiting to be set free has the second too. */
  number?: number;
  held?: number;
}

interface Shown {
  marker: Marker;
  el: HTMLDivElement;
  pip: Pip;
  from: LatLng;
  at: LatLng;
  since: number;
  /** Metres from `from` to where it is going. */
  far: number;
}

export interface Trail {
  side: 'hunter' | 'runner';
  points: LatLng[];
  kind: 'pings' | 'track';
}

const SIDE = { hunter: { day: '#ff5a1f', night: '#ff5a1f' }, runner: { day: '#111111', night: '#ffffff' } };
/** The course is always drawn over the map in magenta. */
const COURSE = { day: '#c4007a', night: '#ff5cbc' };
const PAPER = { day: '#ffffff', night: '#0e0e0e' };
const AWAY = { day: '#e5e6e9', night: '#0b0c0e' };
/** Where nobody can have been, by what the hunters found out. */
const SHADE = { day: { colour: '#15171c', opacity: 0.46 }, night: { colour: '#000000', opacity: 0.62 } };
const GLIDE = 1000;
/** Pixels something must move before it is worth drawing again. */
const SEEN = 1 / 3;
const FOLLOW = 700;
const STEER = 130;
/** How long names on the map take to fade in. After the smallest move, the map is drawn every frame until they have. */
const FADE = 150;
/** How long a finger stays on one spot before that marks it. */
const HOLD = 550;
/** Dots of the screen that the map moves at a time while it keeps up with someone. */
const STRIDE = 1.5;
const ease = (t: number) => t * t * (3 - 2 * t);
const EMPTY = { type: 'FeatureCollection', features: [] } as GeoJSON.FeatureCollection;
const ring = (points: LatLng[]) => {
  const r = points.map((p) => [p.lng, p.lat]);
  return r.length ? [...r, r[0]] : r;
};
/** What a screen reader says for something on the map: what its shape and its name show, and no more. */
const spoken = ({ id, kind, side, label = 'Someone', note, why, number }: Pip) =>
  kind === 'me' ? 'You'
    : kind === 'control' ? `Objective ${number}`
    : kind === 'drop' || kind === 'mark' || kind === 'start' ? label
    // Not how long ago. That changes every second, and the list below the map says it.
    : kind === 'ping' ? (id === 'last' ? 'Your last ping' : `${label}, last ping`)
    : [label, side, why, note].filter(Boolean).join(', ');
const polygon = (rings: number[][][]): GeoJSON.Feature => ({
  type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: rings },
});
/** Pixels around what has to be seen, and as close as it gets for that. */
const EDGE = 28;
const CLOSEST = 17.5;
const around = (points: LatLng[]) => points.reduce((b, p) => b.extend([p.lng, p.lat]), new LngLatBounds());
/** Slanted lines, as on orienteering maps over ground that nobody may enter. The tile repeats without a seam. */
function hatching(colour: string) {
  const size = 22, half = 1.5;
  const data = new Uint8ClampedArray(size * size * 4);
  const rgb = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const off = Math.abs(((x + y + 1) % size) - size / 2) / Math.SQRT2;
      data.set([...rgb, 255 * Math.max(0, Math.min(1, half + 0.5 - off))], (y * size + x) * 4);
    }
  }
  return { width: size, height: size, data };
}
const WORLD = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]];

/**
 * Everything drawn on the map. Screens describe what to show; this animates it.
 * A game is mostly waiting, so nothing runs between one visible change and the next.
 */
export class MapEngine {
  readonly map: MapLibre;
  /** For what lies on the map, with the players on top of it. */
  readonly ground = Object.assign(document.createElement('div'), { className: 'ground' });
  private ready = false;
  private frame = 0;
  private timer = 0;
  private base: Zone | null = null;
  private baseKey = '';
  private live: ZoneState | null = null;
  private clock: () => number = net.now;
  private zoneDrawn = '';
  private nextDrawn = '';
  private pips = new Map<string, Shown>();
  private trails: Trail[] = [];
  private corners: Marker[] = [];
  private padding = { top: 0, bottom: 0, left: 0, right: 0 };
  onTap: ((p: LatLng) => void) | null = null;
  /** Called when a finger rests on one spot for a moment. */
  onHold: ((p: LatLng) => void) | null = null;
  /** Called when the player drags the map themselves. */
  onPan: (() => void) | null = null;

  constructor(el: HTMLElement, private skin: Skin) {
    // Players stand out on the map they are on, whatever the colours of the rest of the app.
    el.dataset.map = skin.theme;
    this.map = new MapLibre({
      container: el,
      style: mapStyle(skin),
      center: [-0.1657, 51.5073],
      zoom: 13,
      maxPitch: 65,
      attributionControl: false,
      fadeDuration: FADE,
      transformRequest: viaKept,
    });
    this.map.getCanvas().after(this.ground);
    void importScriptInWorkers(keptUrl).catch(() => {});
    this.map.on('error', (e) => {
      console.error(e.error);
      const { sourceId, tile } = e as { sourceId?: string; tile?: Tile };
      if (sourceId === 'osm') this.mender.missed(tile?.tileID.canonical);
    });
    this.map.on('sourcedata', ({ sourceId, tile }) => {
      if (sourceId !== 'osm' || !tile) return;
      const { z, x, y } = tile.tileID.canonical;
      drew(`${z}/${x}/${y}`);
    });
    this.map.addControl(new AttributionControl({ compact: true }), 'top-left');
    this.map.on('style.load', () => this.dress());
    // Show the map credit in full at first, then fold it to its button.
    this.map.once('idle', () => setTimeout(() => {
      const credit = el.querySelector('.maplibregl-ctrl-attrib');
      credit?.classList.remove('maplibregl-compact-show');
      credit?.removeAttribute('open');
    }, 3000));
    this.map.on('click', (e) => !this.held && this.onTap?.({ lat: e.lngLat.lat, lng: e.lngLat.lng }));
    this.watchHolds(el);
    this.map.on('dragstart', () => this.onPan?.());
    this.map.on('resize', () => this.keeper.hurry());
    this.map.on('movestart', (e) => e.originalEvent && (this.whole = null));
    this.map.on('rotate', () => this.turnHeadings());
    this.map.on('move', () => this.draw());
  }

  private sleeping = false;
  /** Shows the whole zone, and has been left like that. */
  private whole: { view: View; pitch: number } | null = null;
  private keeper = new Keeper();
  private missed: { pips?: Pip[]; view?: () => void } = {};
  /** Set while nobody can see the map, so that no battery is spent on it. It catches up when it wakes. */
  get asleep() {
    return this.sleeping;
  }
  set asleep(on: boolean) {
    if (on === this.sleeping) return;
    this.sleeping = on;
    this.mender.resting = on;
    // Hidden things do not animate either.
    this.map.getCanvasContainer().style.visibility = on ? 'hidden' : '';
    if (on) {
      this.stopMoving();
      return;
    }
    const { pips, view } = this.missed;
    this.missed = {};
    if (pips) this.setPips(pips);
    for (const s of this.pips.values()) s.since = 0;
    this.drawTrails();
    view?.();
    this.map.triggerRepaint();
    this.wake();
  }

  private held = false;
  private touched = false;
  private watchHolds(el: HTMLElement) {
    let timer = 0;
    let from = { x: 0, y: 0, at: 0 };
    /** The press is still on one spot, and nothing has come of it yet. */
    let waiting = false;
    const stop = () => {
      clearTimeout(timer);
      waiting = false;
    };
    const hold = () => {
      stop();
      this.held = true;
      const box = el.getBoundingClientRect();
      const at = this.map.unproject([from.x - box.left, from.y - box.top]);
      this.onHold?.({ lat: at.lat, lng: at.lng });
    };
    el.addEventListener('pointerdown', (e) => {
      stop();
      this.held = false;
      this.touched = true;
      this.map._fadeDuration = FADE;
      // A second finger means they are zooming.
      if (!e.isPrimary || e.button !== 0 || !this.onHold) return;
      from = { x: e.clientX, y: e.clientY, at: e.timeStamp };
      waiting = true;
      timer = window.setTimeout(hold, HOLD);
    });
    el.addEventListener('pointermove', (e) => Math.hypot(e.clientX - from.x, e.clientY - from.y) > 9 && stop());
    for (const type of ['pointerup', 'pointercancel', 'pointerleave'] as const) {
      el.addEventListener(type, (e) => {
        // A busy phone hears of the finger lifting before its own clock, although it was down for long enough.
        if (type === 'pointerup' && waiting && e.timeStamp - from.at >= HOLD) hold();
        stop();
        this.touched = false;
        this.zooming.until = 0;
      });
    }
    // Their own zooming, not the map keeping up with them.
    this.map.on('movestart', (e) => e.originalEvent && stop());
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  destroy() {
    // Screens tidy up after the map has gone, and must not draw on it.
    this.ready = false;
    this.sleeping = true;
    this.stopMoving();
    this.mender.stop();
    this.map.remove();
  }

  private mender = new Mender((holes) => {
    const from = this.map.getSource('osm') as VectorTileSource | undefined;
    if (holes) this.map.refreshTiles('osm', holes);
    else from?.setUrl(from.url);
  });
  /** There is signal again, so whatever is missing from the map is fetched, or taken from the phone. */
  mend = () => this.mender.hurry();

  /** The same map in other colours, or drawn another way. Everything on it stays where it is. */
  setSkin(skin: Skin) {
    if (skin === this.skin) return;
    this.skin = skin;
    this.ready = false;
    this.map.getContainer().dataset.map = skin.theme;
    this.map.setStyle(mapStyle(skin), { diff: false });
  }

  private dress() {
    const { map, skin: { theme, look } } = this;
    if (look === 'detailed') for (const [id, picture, pixelRatio] of spotImages(theme)) map.addImage(id, picture, { pixelRatio });
    for (const id of ['off', 'outside', 'edge', 'next', 'final', 'clues', 'trails']) map.addSource(id, { type: 'geojson', data: EMPTY, tolerance: 0.02 });
    const under = map.getLayer('street-name') ? 'street-name' : undefined;
    // Off limits is under the paper, so that whatever of it is outside the zone fades with the rest, and under the names of lakes.
    const low = map.getLayer('water-name') ? 'water-name' : under;
    map.addImage('hatching', hatching(COURSE[theme]), { pixelRatio: 2 });
    map.addLayer({ id: 'off', type: 'fill', source: 'off', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-pattern': 'hatching' } }, low);
    map.addLayer({ id: 'off-edge', type: 'line', source: 'off', filter: ['==', ['geometry-type'], 'LineString'], layout: { 'line-join': 'round' }, paint: { 'line-color': COURSE[theme], 'line-width': 2.5 } }, low);
    // Out of bounds, everything goes grey.
    map.addLayer({ id: 'outside', type: 'fill', source: 'outside', paint: { 'fill-color': AWAY[theme], 'fill-opacity': theme === 'day' ? 0.72 : 0.66 } }, under);
    map.addLayer({ id: 'edge-case', type: 'line', source: 'edge', layout: { 'line-join': 'round' }, paint: { 'line-color': PAPER[theme], 'line-width': 9 } });
    map.addLayer({ id: 'edge', type: 'line', source: 'edge', layout: { 'line-join': 'round' }, paint: { 'line-color': COURSE[theme], 'line-width': 4.5 } });
    map.addLayer({ id: 'next', type: 'line', source: 'next', layout: { 'line-join': 'round' }, paint: { 'line-color': COURSE[theme], 'line-width': 2.5, 'line-dasharray': [3, 2] } });
    map.addLayer({ id: 'final-fill', type: 'fill', source: 'final', paint: { 'fill-color': COURSE[theme], 'fill-opacity': 0.14 } });
    map.addLayer({ id: 'final', type: 'line', source: 'final', paint: { 'line-color': COURSE[theme], 'line-width': 2, 'line-dasharray': [3, 2] } });
    map.addLayer({ id: 'clues', type: 'line', source: 'clues', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': SIDE.hunter[theme], 'line-width': 2 } });
    const colour = ['match', ['get', 'side'], 'hunter', SIDE.hunter[theme], SIDE.runner[theme]] as never;
    map.addLayer({ id: 'tracks', type: 'line', source: 'trails', filter: ['==', ['get', 'kind'], 'track'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': colour, 'line-width': 3, 'line-opacity': 0.65 } });
    map.addLayer({ id: 'ping-trail', type: 'line', source: 'trails', filter: ['==', ['get', 'kind'], 'pings'], layout: { 'line-cap': 'round' }, paint: { 'line-color': colour, 'line-width': 2.5, 'line-dasharray': [0.1, 2.2], 'line-opacity': 0.8 } });
    this.ready = true;
    this.zoneDrawn = this.nextDrawn = '';
    this.wake();
    this.drawTrails();
    this.drawGhost();
    this.drawOff();
    this.drawClues();
  }

  // ---- zone --------------------------------------------------------------------

  setZone(base: Zone | null, live: ZoneState | null = null, clock: () => number = net.now) {
    if (base !== this.base) this.baseKey = JSON.stringify(base);
    this.base = base;
    this.live = live;
    this.clock = clock;
    this.wake();
    // Every message from the game brings the same ones again.
    if (JSON.stringify(base?.off ?? []) !== this.offDrawn) this.drawOff();
  }

  private offDrawn = '[]';
  /** Areas where nobody may go. */
  private drawOff() {
    if (!this.ready) return;
    const off = this.base?.off ?? [];
    this.offDrawn = JSON.stringify(off);
    // The line is one of its own, because a shape that is only begun, or is twisted, may have no inside to go round.
    this.source('off').setData({
      type: 'FeatureCollection',
      features: off.filter((a) => a.length > 1).flatMap((a) => [
        ...(a.length > 2 ? [polygon([ring(a)])] : []),
        { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: ring(a) } },
      ]),
    });
  }

  /** What the hunters found out, about these runners. */
  setClues(clues: Clue[], ids: string[]) {
    const about = ids.filter((id) => clues.some((c) => c.yes.includes(id) || c.no.includes(id)));
    const key = JSON.stringify([clues, about]);
    if (key === this.cluesKey) return;
    this.cluesKey = key;
    this.clues = { clues, about };
    this.drawClues();
  }
  private cluesKey = '';
  private clues: { clues: Clue[]; about: string[] } = { clues: [], about: [] };
  private drawClues() {
    if (!this.ready) return;
    const { map, base, skin: { theme }, clues: { clues, about } } = this;
    if (map.getLayer('shade')) map.removeLayer('shade');
    if (map.getSource('shade')) map.removeSource('shade');
    this.source('clues').setData(base && clues.length ? { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: edges(base, clues) } } : EMPTY);
    if (!base || !about.length) return;
    const canvas = document.createElement('canvas');
    const { colour, opacity } = SHADE[theme];
    const coordinates = shade(canvas, base, clues, about, colour);
    map.addSource('shade', { type: 'canvas', canvas, coordinates, animate: false } as CanvasSourceSpecification);
    map.addLayer({ id: 'shade', type: 'raster', source: 'shade', paint: { 'raster-opacity': opacity, 'raster-fade-duration': 0 } }, 'outside');
  }

  /** How small the zone will be at the end. Where that is stays a secret unless the host chose the spot, so then it sits in the middle. */
  setGhost(circle: Circle | null, words = '') {
    this.ghost = circle;
    this.ghostWords = words;
    this.drawGhost();
  }
  private ghost: Circle | null = null;
  private ghostWords = '';
  private drawGhost() {
    if (!this.ready) return;
    const { base, ghost } = this;
    const edge = base && ghost ? ring(zoneRing(base, ghost)) : [];
    this.source('final').setData(edge.length > 3 ? polygon([edge]) : EMPTY);
    this.ghostTag?.remove();
    this.ghostTag = null;
    if (edge.length < 4) return;
    const el = document.createElement('div');
    el.className = 'ghost-tag';
    el.innerHTML = '<span></span>';
    el.firstElementChild!.textContent = this.ghostWords;
    const foot = edge.reduce((a, b) => (b[1] < a[1] ? b : a));
    // Areas that are off limits can push it to one side. There a longer line of words goes inwards, so that it stays on the screen.
    const across = baseRing(base!).map((p) => p.lng);
    const [west, east] = [Math.min(...across), Math.max(...across)];
    const side = this.ghostWords.length > 12 ? (ghost!.c.lng - west) / (east - west) : 0.5;
    const anchor = side < 0.35 ? 'top-left' : side > 0.65 ? 'top-right' : 'top';
    this.ghostTag = new Marker({ element: el, anchor }).setLngLat([ghost!.c.lng, foot[1]]).addTo(this.map);
    // Under everyone who is there, and not on top of them.
    this.map.getCanvas().after(el);
  }
  private ghostTag: Marker | null = null;

  /** Draws the zone if it has changed. Says how long until its edge will have visibly moved. */
  private drawZone(scale: number): number {
    const { base, live } = this;
    if (!base) {
      if (this.zoneDrawn === 'none') return Infinity;
      this.zoneDrawn = this.nextDrawn = 'none';
      for (const id of ['outside', 'edge', 'next']) this.source(id).setData(EMPTY);
      return Infinity;
    }
    const now = this.clock();
    const k = live && circleAt(live, now);
    const key = this.baseKey + (k ? `${k.r.toFixed(1)}:${k.c.lat.toFixed(6)}:${k.c.lng.toFixed(6)}` : '');
    if (key !== this.zoneDrawn) {
      this.zoneDrawn = key;
      const edge = ring(k ? zoneRing(base, k) : baseRing(base));
      this.source('outside').setData(polygon(edge.length > 3 ? [WORLD, edge] : [WORLD]));
      this.source('edge').setData(edge.length > 3 ? polygon([edge]) : EMPTY);
    }
    const more = live && live.stages > 0 && now < live.end;
    const nextKey = more ? this.baseKey + JSON.stringify(live.to) : '-';
    if (nextKey !== this.nextDrawn) {
      this.nextDrawn = nextKey;
      const next = more ? ring(zoneRing(base, live.to)) : [];
      this.source('next').setData(next.length > 3 ? polygon([next]) : EMPTY);
    }
    if (!more) return Infinity;
    if (now < live.start) return live.start - now;
    const far = Math.abs(live.from.r - live.to.r) + distance(live.from.c, live.to.c);
    return Math.min(live.end - now, Math.max(66, ((live.end - live.start) * SEEN) / (far * scale)));
  }

  private source(id: string) {
    return this.map.getSource(id) as GeoJSONSource;
  }

  // ---- camera --------------------------------------------------------------------

  /** Keeps the action clear of whatever panel is covering the map. */
  setPadding(p: Partial<typeof this.padding>) {
    this.padding = { top: 0, bottom: 0, left: 0, right: 0, ...p };
  }

  private room(gap: number) {
    const { clientWidth: w, clientHeight: h } = this.map.getContainer();
    const p = this.padding;
    // On a very short map, a little overlap beats an impossible fit.
    const v = Math.min(1, Math.max(0, h - 120) / Math.max(1, p.top + p.bottom + gap * 2));
    const u = Math.min(1, Math.max(0, w - 120) / Math.max(1, p.left + p.right + gap * 2));
    return { top: (p.top + gap) * v, bottom: (p.bottom + gap) * v, left: (p.left + gap) * u, right: (p.right + gap) * u };
  }

  fitZone({ pitch = 0, instant = false } = {}) {
    if (!this.base) return;
    if (this.sleeping) return void (this.missed.view = () => this.fitZone({ pitch, instant: true }));
    const points = this.zoneNow(this.base);
    this.fit(points, { pitch, instant });
    const view = this.viewOf(points, pitch);
    this.whole = view && { view, pitch };
  }

  /** Moves the map if it shows the whole zone and has to, now that the zone, the players or the room for them are different. */
  keepZone() {
    if (!this.whole || !this.base || this.sleeping) return;
    const view = this.viewOf(this.zoneNow(this.base), this.whole.pitch);
    if (view && this.keeper.moves(this.whole.view, view, performance.now())) this.fitZone({ pitch: this.whole.pitch });
  }

  /** The zone as it is now, with whoever is outside it but not outside what it was at the start. */
  private zoneNow(base: Zone): LatLng[] {
    if (!this.live) return baseRing(base);
    const all = around(baseRing(base));
    const others = [...this.pips.values()].map((s) => s.pip).filter((p) => p.kind !== 'waiting' && p.kind !== 'start' && all.contains([p.lng, p.lat]));
    return [...zoneRing(base, circleAt(this.live, this.clock())), ...others];
  }

  private viewOf(points: LatLng[], pitch: number, edge = EDGE): View | null {
    const { clientWidth: w, clientHeight: h } = this.map.getContainer();
    const places = points.map((p) => MercatorCoordinate.fromLngLat(p)).map(({ x, y }): [number, number] => [x, y]);
    return aim(places, w, h, this.room(edge), pitch, CLOSEST);
  }

  /** Whether the closest tiles there are get drawn while the whole of a zone is on the screen. */
  showsAll(zone: Zone): boolean {
    return (this.map.cameraForBounds(around(baseRing(zone)), { padding: this.room(EDGE) })?.zoom ?? DEEPEST) >= DEEPEST;
  }

  fit(points: LatLng[], { pitch = 0, instant = false, edge = EDGE } = {}) {
    if (!points.length) return;
    this.whole = null;
    if (this.sleeping) return void (this.missed.view = () => this.fit(points, { pitch, instant: true, edge }));
    this.letGo();
    this.zooming.until = 0;
    const view = this.viewOf(points, pitch, edge);
    if (!view) return;
    const center = new MercatorCoordinate(view.x / 512, view.y / 512).toLngLat();
    this.map.flyTo({ center, zoom: view.zoom, pitch, bearing: 0, duration: instant ? 0 : 900 });
  }

  goTo(p: LatLng, zoom?: number, { instant = false, bearing }: { instant?: boolean; bearing?: number } = {}) {
    this.whole = null;
    if (this.sleeping) return void (this.missed.view = () => this.goTo(p, zoom, { instant: true, bearing }));
    // Keeping up with someone must not cut short the zoom that began it.
    const left = zoom === undefined && !instant ? this.zooming.until - performance.now() : 0;
    const to = left > 0 ? this.zooming.to : zoom;
    this.letGo();
    if (zoom !== undefined && !instant) this.zooming = { to: zoom, until: performance.now() + FOLLOW };
    const m = this.room(0);
    const at = {
      center: [p.lng, p.lat] as [number, number],
      zoom: to ?? this.map.getZoom(),
      offset: [(m.left - m.right) / 2, (m.top - m.bottom) / 2] as [number, number],
    };
    if (to === undefined && !instant && this.follow(p, at.offset, bearing)) return;
    this.map.easeTo({ ...at, ...(bearing === undefined ? {} : { bearing }), duration: instant ? 0 : Math.max(left, FOLLOW) });
    if (left > 0) this.zooming = { to: this.zooming.to, until: performance.now() + FOLLOW };
  }

  private zooming = { to: 0, until: 0 };
  private step = 0;
  /**
   * Keeping up with someone on foot moves the map a few pixels a second, and drawing the map is the
   * most expensive thing a phone does here. So draw it once every dot or two, not every frame, and let names
   * change at once: fading them over would have it drawn all the time after all.
   */
  private follow(p: LatLng, shift: [number, number], bearing = this.map.getBearing()): boolean {
    const { map } = this;
    const { clientWidth: w, clientHeight: h } = map.getContainer();
    const middle: [number, number] = [w / 2 + shift[0], h / 2 + shift[1]];
    const to = map.project([p.lng, p.lat]);
    const from = map.unproject(middle);
    const turned = map.getBearing();
    const turn = turnBetween(turned, bearing);
    // Turning moves the far corners of the screen the most.
    const dots = (Math.hypot(to.x - middle[0], to.y - middle[1]) + (Math.abs(turn) * Math.hypot(w, h)) / 115) * devicePixelRatio;
    const steps = Math.ceil(dots / STRIDE);
    if (steps > FOLLOW / 33) return false;
    this.map._fadeDuration = 0;
    const next = (i: number) => {
      // Fingers on the map come first.
      if (i > steps || this.touched) return;
      const k = ease(i / steps);
      const at = lerpLatLng({ lat: from.lat, lng: from.lng }, p, k);
      map.easeTo({ center: [at.lng, at.lat], offset: shift, bearing: turned + turn * k, duration: 0 });
      this.step = window.setTimeout(next, FOLLOW / steps, i + 1);
    };
    next(1);
    return true;
  }

  private aim: { p: LatLng; way: number; there?: boolean } | null = null;
  private steering = 0;
  /**
   * Keeps this spot in the middle and this way at the top, for walking with the map held in front of you.
   * It eases after a turn and then rests, and draws only as often as there is something to see.
   */
  steer(p: LatLng, way: number) {
    this.whole = null;
    if (this.aim?.there && this.aim.way === way && this.aim.p === p) return;
    for (const s of this.pips.values()) {
      if (s.pip.kind !== 'me') continue;
      s.pip = { ...s.pip, heading: way };
      this.turnHeading(s.el, s.pip);
    }
    if (this.sleeping) return void (this.missed.view = () => this.goTo(p, undefined, { instant: true, bearing: way }));
    this.aim = { p, way };
    if (this.steering) return;
    clearTimeout(this.step);
    let last = performance.now();
    const next = () => {
      this.steering = 0;
      const { aim, map } = this;
      if (!aim || this.touched) return;
      const zooming = this.zooming.until - performance.now();
      if (zooming > 0) return void (this.steering = window.setTimeout(next, zooming));
      const m = this.room(0);
      const shift: [number, number] = [(m.left - m.right) / 2, (m.top - m.bottom) / 2];
      const { clientWidth: w, clientHeight: h } = map.getContainer();
      const middle: [number, number] = [w / 2 + shift[0], h / 2 + shift[1]];
      const to = map.project([aim.p.lng, aim.p.lat]);
      const from = map.unproject(middle);
      const turned = map.getBearing();
      const turn = turnBetween(turned, aim.way);
      const dots = (Math.hypot(to.x - middle[0], to.y - middle[1]) + (Math.abs(turn) * Math.hypot(w, h)) / 115) * devicePixelRatio;
      const now = performance.now();
      const k = dots < 2 ? 1 : 1 - Math.exp((last - now) / STEER);
      last = now;
      if (dots > 0.5) {
        const at = lerpLatLng({ lat: from.lat, lng: from.lng }, aim.p, k);
        map.easeTo({ center: [at.lng, at.lat], offset: shift, bearing: wrap(turned + turn * k), duration: 0 });
      }
      if (k === 1) return void (aim.there = true);
      // As long as it takes to move by one dot of the screen, and never more than 30 times a second.
      this.steering = window.setTimeout(next, Math.max(33, -STEER * Math.log(1 - 1 / (dots * (1 - k) + 1))));
    };
    this.steering = window.setTimeout(next, 16);
  }
  /** Stops keeping up, and leaves the map where it is. */
  letGo = () => {
    clearTimeout(this.step);
    clearTimeout(this.steering);
    this.steering = 0;
    this.aim = null;
    this.map._fadeDuration = FADE;
  };

  /** Metres from the middle of the view to its nearest edge, for sizing new zones. */
  reach(): number {
    const b = this.map.getBounds();
    const c = this.map.getCenter();
    const mid = { lat: c.lat, lng: c.lng };
    return Math.min(distance(mid, { lat: b.getNorth(), lng: c.lng }), distance(mid, { lat: c.lat, lng: b.getEast() }));
  }

  get center(): LatLng {
    const c = this.map.getCenter();
    return { lat: c.lat, lng: c.lng };
  }

  // ---- players ---------------------------------------------------------------------

  /** With `glide` off everyone is put right where they are, for a replay that moves them many times a second itself. */
  setPips(pips: Pip[], { glide = true } = {}) {
    if (this.sleeping) return void (this.missed.pips = pips);
    const keep = new Set(pips.map((p) => p.id));
    for (const [id, s] of this.pips) {
      if (keep.has(id)) continue;
      s.marker.remove();
      this.pips.delete(id);
    }
    const t = performance.now();
    for (const pip of pips) {
      let s = this.pips.get(pip.id);
      if (s && (s.pip.kind !== pip.kind || s.pip.side !== pip.side)) {
        s.marker.remove();
        this.pips.delete(pip.id);
        s = undefined;
      }
      if (!s) {
        const el = document.createElement('div');
        el.className = `pip pip-${pip.kind} side-${pip.side}`;
        el.setAttribute('role', 'img');
        // Until labels.ts has found a place for it, so that names never lie on one heap.
        el.dataset.name = 'none';
        el.innerHTML = '<i class="acc"></i><i class="cone"></i><i class="wave"></i><b></b><span></span>';
        const marker = new Marker({ element: el }).setLngLat([pip.lng, pip.lat]).addTo(this.map);
        s = { marker, el, pip, from: pip, at: pip, since: 0, far: 0 };
        this.pips.set(pip.id, s);
        this.paintPip(s, null);
        this.wake();
        continue;
      }
      const before = s.pip;
      if (before.lat !== pip.lat || before.lng !== pip.lng) {
        // Live players glide. A ping, or a leap no one could run, lands where it is.
        const jump = !glide || pip.kind === 'ping' || pip.kind === 'drop' || pip.kind === 'mark' || pip.kind === 'control' || pip.kind === 'waiting' || distance(s.at, pip) > 150;
        s.from = jump ? pip : s.at;
        s.far = distance(s.from, pip);
        s.since = t;
      }
      if (s.since === t || before.acc !== pip.acc) this.wake();
      s.pip = pip;
      this.paintPip(s, before);
    }
  }

  private paintPip({ el, pip }: Shown, before: Pip | null) {
    const dot = el.children[3] as HTMLElement;
    const tag = el.children[4] as HTMLElement;
    const initial = pip.kind === 'me' || pip.kind === 'drop' || pip.kind === 'mark' || pip.kind === 'start' ? ''
      : pip.kind === 'control' ? String(pip.number)
      : initialOf(pip.label ?? '');
    if (dot.textContent !== initial) dot.textContent = initial;
    const text = [pip.label, pip.note].filter(Boolean).join(' · ');
    if (tag.textContent !== text) tag.textContent = text;
    const name = spoken(pip);
    if (el.getAttribute('aria-label') !== name) el.setAttribute('aria-label', name);
    el.classList.toggle('exposed', !!pip.exposed);
    el.style.setProperty('--fresh', String(pip.fresh ?? 1));
    if (pip.held !== undefined) el.style.setProperty('--held', String(pip.held));
    if (pip.kind === 'me' && (!before || before.heading !== pip.heading)) this.turnHeading(el, pip);
    if (before && pip.pulse !== before.pulse) {
      const wave = el.children[2] as HTMLElement;
      wave.style.animation = 'none';
      void wave.offsetWidth;
      wave.style.animation = '';
    }
  }

  private turnHeading(el: HTMLElement, pip: Pip) {
    const known = typeof pip.heading === 'number';
    el.classList.toggle('moving', known);
    if (known) el.style.setProperty('--heading', `${pip.heading! - this.map.getBearing()}deg`);
  }

  private turnHeadings() {
    for (const s of this.pips.values()) if (s.pip.kind === 'me') this.turnHeading(s.el, s.pip);
  }

  // ---- trails ------------------------------------------------------------------------

  setTrails(trails: Trail[]) {
    this.trails = trails;
    this.drawTrails();
  }

  private drawTrails() {
    if (!this.ready || this.sleeping) return;
    this.source('trails').setData({
      type: 'FeatureCollection',
      features: this.trails
        .filter((t) => t.points.length > 1)
        .map((t) => ({
          type: 'Feature',
          properties: { side: t.side, kind: t.kind },
          geometry: { type: 'LineString', coordinates: t.points.map((p) => [p.lng, p.lat]) },
        })),
    });
  }

  // ---- drawing a zone by hand ----------------------------------------------------------

  /** Draggable handles for the zone editor. */
  setCorners(points: LatLng[], onMove: (index: number, p: LatLng) => void, kind: 'corner' | 'centre' | 'area' | 'end' = 'corner') {
    if (this.corners.length !== points.length || this.corners.some((m) => m.getElement().dataset.kind !== kind)) {
      this.corners.forEach((m) => m.remove());
      this.corners = points.map((p, i) => {
        const el = document.createElement('div');
        el.className = `handle handle-${kind}${points.length > 8 || kind === 'area' ? ' handle-many' : ''}`;
        el.dataset.kind = kind;
        el.setAttribute('role', 'img');
        el.setAttribute('aria-label', kind === 'centre' ? 'Middle of the zone' : kind === 'end' ? 'Where the zone ends' : `Corner ${i + 1} of the ${kind === 'area' ? 'area' : 'zone'}`);
        return new Marker({ element: el, draggable: true }).setLngLat([p.lng, p.lat]).addTo(this.map);
      });
      this.corners.forEach((m, i) => {
        m.on('drag', () => this.moved(i, m));
      });
    }
    this.moved = (i, m) => onMove(i, { lat: m.getLngLat().lat, lng: m.getLngLat().lng });
    this.corners.forEach((m, i) => m.setLngLat([points[i].lng, points[i].lat]));
  }
  private moved: (i: number, m: Marker) => void = () => {};

  // ---- moving things -----------------------------------------------------------------------

  /** Draws in the next frame. Called whenever there may be something new to see. */
  private wake() {
    if (this.frame || this.sleeping) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private stopMoving() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    clearTimeout(this.timer);
    this.letGo();
    this.map.stop();
  }

  private draw() {
    clearTimeout(this.timer);
    if (this.sleeping) return;
    const scale = 1 / this.metresPerPixel();
    const wait = Math.min(this.ready ? this.drawZone(scale) : Infinity, this.drawPips(scale));
    if (wait < 20) this.wake();
    else if (wait < Infinity) this.timer = window.setTimeout(() => this.wake(), wait);
  }

  /** Moves everyone along. Says how long until somebody will have visibly moved again. */
  private drawPips(scale: number): number {
    const t = performance.now();
    let wait = Infinity;
    for (const s of this.pips.values()) {
      const glide = s.pip.kind === 'me' ? GLIDE / 2 : GLIDE;
      const k = Math.min(1, (t - s.since) / glide);
      const at = k >= 1 ? s.pip : lerpLatLng(s.from, s.pip, k);
      if (at.lat !== s.at.lat || at.lng !== s.at.lng) {
        s.at = { lat: at.lat, lng: at.lng };
        s.marker.setLngLat([at.lng, at.lat]);
      }
      if (k < 1) wait = Math.min(wait, glide * (1 - k), (glide * SEEN) / (s.far * scale));
      if (s.pip.acc || s.el.style.getPropertyValue('--acc')) {
        const px = `${Math.round(Math.min(600, (s.pip.acc ?? 0) * 2 * scale))}px`;
        if (s.el.style.getPropertyValue('--acc') !== px) s.el.style.setProperty('--acc', px);
      }
    }
    return wait;
  }

  private metresPerPixel() {
    const c = this.center;
    const a = this.map.project([c.lng, c.lat]);
    const e = offset(c, 100, 90);
    const b = this.map.project([e.lng, e.lat]);
    return 100 / Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
  }
}
