import {
  AttributionControl,
  type GeoJSONSource,
  LngLatBounds,
  Map as MapLibre,
  Marker,
  setWorkerUrl,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { type LatLng, distance, lerpLatLng, offset } from '../../shared/geo';
import { type Circle, type Zone, type ZoneState, baseRing, circleAt, zoneRing } from '../../shared/zone';
import { turnBetween, wrap } from '../heading';
import { net } from '../net';
import { metres } from '../ui/format';
import { type Theme, mapStyle } from './style';

setWorkerUrl(workerUrl);
// This file is loaded while the home screen is idle. The map's other half can come then too.
void fetch(workerUrl, { priority: 'low' }).catch(() => {});

export interface Pip extends LatLng {
  id: string;
  kind: 'me' | 'hunter' | 'runner' | 'ping' | 'drop' | 'mark' | 'control' | 'waiting';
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
const GLIDE = 1000;
/** Pixels something must move before it is worth drawing again. */
const SEEN = 1 / 3;
const FOLLOW = 700;
const STEER = 130;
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
    : kind === 'drop' || kind === 'mark' ? label
    // Not how long ago. That changes every second, and the list below the map says it.
    : kind === 'ping' ? (id === 'last' ? 'Your last ping' : `${label}, last ping`)
    : [label, side, why, note].filter(Boolean).join(', ');
const polygon = (rings: number[][][]): GeoJSON.Feature => ({
  type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: rings },
});
const WORLD = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]];

/**
 * Everything drawn on the map. Screens describe what to show; this animates it.
 * A game is mostly waiting, so nothing runs between one visible change and the next.
 */
export class MapEngine {
  readonly map: MapLibre;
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

  constructor(el: HTMLElement, private theme: Theme) {
    this.map = new MapLibre({
      container: el,
      style: mapStyle(theme),
      center: [-0.1657, 51.5073],
      zoom: 13,
      maxPitch: 65,
      attributionControl: false,
      fadeDuration: 150,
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
    this.map.on('rotate', () => this.turnHeadings());
    this.map.on('move', () => this.draw());
  }

  private sleeping = false;
  private missed: { pips?: Pip[]; view?: () => void } = {};
  /** Set while nobody can see the map, so that no battery is spent on it. It catches up when it wakes. */
  get asleep() {
    return this.sleeping;
  }
  set asleep(on: boolean) {
    if (on === this.sleeping) return;
    this.sleeping = on;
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
    let from = { x: 0, y: 0 };
    const stop = () => clearTimeout(timer);
    el.addEventListener('pointerdown', (e) => {
      stop();
      this.held = false;
      this.touched = true;
      // A second finger means they are zooming.
      if (!e.isPrimary || e.button !== 0 || !this.onHold) return;
      from = { x: e.clientX, y: e.clientY };
      const box = el.getBoundingClientRect();
      timer = window.setTimeout(() => {
        this.held = true;
        const at = this.map.unproject([from.x - box.left, from.y - box.top]);
        this.onHold?.({ lat: at.lat, lng: at.lng });
      }, 550);
    });
    el.addEventListener('pointermove', (e) => Math.hypot(e.clientX - from.x, e.clientY - from.y) > 9 && stop());
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
      el.addEventListener(type, () => {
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
    this.map.remove();
  }

  setTheme(theme: Theme) {
    if (theme === this.theme) return;
    this.theme = theme;
    this.ready = false;
    this.map.setStyle(mapStyle(theme), { diff: false });
  }

  private dress() {
    const { map, theme } = this;
    for (const id of ['outside', 'edge', 'next', 'final', 'trails']) map.addSource(id, { type: 'geojson', data: EMPTY, tolerance: 0.02 });
    const under = map.getLayer('street-name') ? 'street-name' : undefined;
    // Out of bounds is simply off the map: it fades back to blank paper.
    map.addLayer({ id: 'outside', type: 'fill', source: 'outside', paint: { 'fill-color': PAPER[theme], 'fill-opacity': theme === 'day' ? 0.8 : 0.78 } }, under);
    map.addLayer({ id: 'edge-case', type: 'line', source: 'edge', layout: { 'line-join': 'round' }, paint: { 'line-color': PAPER[theme], 'line-width': 9 } });
    map.addLayer({ id: 'edge', type: 'line', source: 'edge', layout: { 'line-join': 'round' }, paint: { 'line-color': COURSE[theme], 'line-width': 4.5 } });
    map.addLayer({ id: 'next', type: 'line', source: 'next', layout: { 'line-join': 'round' }, paint: { 'line-color': COURSE[theme], 'line-width': 2.5, 'line-dasharray': [3, 2] } });
    map.addLayer({ id: 'final-fill', type: 'fill', source: 'final', paint: { 'fill-color': COURSE[theme], 'fill-opacity': 0.14 } });
    map.addLayer({ id: 'final', type: 'line', source: 'final', paint: { 'line-color': COURSE[theme], 'line-width': 2, 'line-dasharray': [3, 2] } });
    const colour = ['match', ['get', 'side'], 'hunter', SIDE.hunter[theme], SIDE.runner[theme]] as never;
    map.addLayer({ id: 'tracks', type: 'line', source: 'trails', filter: ['==', ['get', 'kind'], 'track'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': colour, 'line-width': 3, 'line-opacity': 0.65 } });
    map.addLayer({ id: 'ping-trail', type: 'line', source: 'trails', filter: ['==', ['get', 'kind'], 'pings'], layout: { 'line-cap': 'round' }, paint: { 'line-color': colour, 'line-width': 2.5, 'line-dasharray': [0.1, 2.2], 'line-opacity': 0.8 } });
    this.ready = true;
    this.zoneDrawn = this.nextDrawn = '';
    this.wake();
    this.drawTrails();
    this.drawGhost();
  }

  // ---- zone --------------------------------------------------------------------

  setZone(base: Zone | null, live: ZoneState | null = null, clock: () => number = net.now) {
    if (base !== this.base) this.baseKey = JSON.stringify(base);
    this.base = base;
    this.live = live;
    this.clock = clock;
    this.wake();
  }

  /** Before a game: how small the zone will be at the end. Where it ends up is a secret, so it sits in the middle. */
  setGhost(circle: Circle | null) {
    this.ghost = circle;
    this.drawGhost();
  }
  private ghost: Circle | null = null;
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
    el.firstElementChild!.textContent = `Ends about ${metres(ghost!.r * 2)} wide`;
    const foot = edge.reduce((a, b) => (b[1] < a[1] ? b : a));
    this.ghostTag = new Marker({ element: el, anchor: 'top' }).setLngLat([ghost!.c.lng, foot[1]]).addTo(this.map);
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

  fitZone(opts: { pitch?: number; instant?: boolean } = {}) {
    if (!this.base) return;
    const k = this.live && circleAt(this.live, this.clock());
    this.fit(k ? zoneRing(this.base, k) : baseRing(this.base), opts);
  }

  fit(points: LatLng[], { pitch = 0, instant = false } = {}) {
    if (!points.length) return;
    if (this.sleeping) return void (this.missed.view = () => this.fit(points, { pitch, instant: true }));
    this.letGo();
    this.zooming.until = 0;
    const b = new LngLatBounds();
    for (const p of points) b.extend([p.lng, p.lat]);
    this.map.fitBounds(b, { padding: this.room(28), pitch, bearing: 0, maxZoom: 17.5, duration: instant ? 0 : 900 });
  }

  goTo(p: LatLng, zoom?: number, { instant = false, bearing }: { instant?: boolean; bearing?: number } = {}) {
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
   * most expensive thing a phone does here. So draw it once for each dot of the screen it moves, not every frame.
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
    const steps = Math.ceil(dots);
    if (steps > FOLLOW / 33) return false;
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

  setPips(pips: Pip[]) {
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
        const jump = pip.kind === 'ping' || pip.kind === 'drop' || pip.kind === 'mark' || pip.kind === 'control' || pip.kind === 'waiting' || distance(s.at, pip) > 150;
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
    const initial = pip.kind === 'me' || pip.kind === 'drop' || pip.kind === 'mark' ? ''
      : pip.kind === 'control' ? String(pip.number)
      : [...(pip.label ?? '')][0]?.toUpperCase() ?? '';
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
  setCorners(points: LatLng[], onMove: (index: number, p: LatLng) => void, kind: 'corner' | 'centre' = 'corner') {
    if (this.corners.length !== points.length || this.corners.some((m) => m.getElement().dataset.kind !== kind)) {
      this.corners.forEach((m) => m.remove());
      this.corners = points.map((p, i) => {
        const el = document.createElement('div');
        el.className = `handle handle-${kind}`;
        el.dataset.kind = kind;
        el.setAttribute('role', 'img');
        el.setAttribute('aria-label', kind === 'corner' ? `Corner ${i + 1} of the zone` : 'Middle of the zone');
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
