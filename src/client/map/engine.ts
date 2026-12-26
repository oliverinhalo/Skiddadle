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
import { type Zone, type ZoneState, baseRing, circleAt, zoneRing } from '../../shared/zone';
import { net } from '../net';
import { type Theme, mapStyle } from './style';

setWorkerUrl(workerUrl);

export interface Pip extends LatLng {
  id: string;
  kind: 'me' | 'hunter' | 'runner' | 'ping' | 'drop';
  /** Colour of the player the pip belongs to. */
  side: 'hunter' | 'runner';
  label?: string;
  note?: string;
  acc?: number;
  heading?: number | null;
  /** 1 is fresh, 0 is as old as it gets. */
  fresh?: number;
  exposed?: boolean;
  /** Changes whenever the pip should pulse again. */
  pulse?: number;
}

interface Shown {
  marker: Marker;
  el: HTMLDivElement;
  pip: Pip;
  from: LatLng;
  at: LatLng;
  since: number;
}

export interface Trail {
  side: 'hunter' | 'runner';
  points: LatLng[];
  kind: 'pings' | 'track';
}

const SIDE = { hunter: { day: '#f5333f', night: '#ff5a5f' }, runner: { day: '#1f5bff', night: '#5c8dff' } };
const EDGE = '#ffc400';
const GLIDE = 1000;
const EMPTY = { type: 'FeatureCollection', features: [] } as GeoJSON.FeatureCollection;
const ring = (points: LatLng[]) => {
  const r = points.map((p) => [p.lng, p.lat]);
  return r.length ? [...r, r[0]] : r;
};
const polygon = (rings: number[][][]): GeoJSON.Feature => ({
  type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: rings },
});
const WORLD = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]];

/** Everything drawn on the map. Screens describe what to show; this animates it. */
export class MapEngine {
  readonly map: MapLibre;
  private ready = false;
  private frame = 0;
  private base: Zone | null = null;
  private live: ZoneState | null = null;
  private clock: () => number = net.now;
  private zoneDrawn = '';
  private pips = new Map<string, Shown>();
  private trails: Trail[] = [];
  private corners: Marker[] = [];
  private padding = { top: 0, bottom: 0, left: 0, right: 0 };
  onTap: ((p: LatLng) => void) | null = null;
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
    this.map.on('click', (e) => this.onTap?.({ lat: e.lngLat.lat, lng: e.lngLat.lng }));
    this.map.on('dragstart', () => this.onPan?.());
    this.map.on('rotate', () => this.turnHeadings());
    const loop = () => {
      this.frame = requestAnimationFrame(loop);
      this.draw();
    };
    loop();
  }

  destroy() {
    cancelAnimationFrame(this.frame);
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
    map.addImage('hatch', hatch(theme), { pixelRatio: 2 });
    for (const id of ['outside', 'edge', 'next', 'trails']) map.addSource(id, { type: 'geojson', data: EMPTY, tolerance: 0.02 });
    const under = map.getLayer('street-name') ? 'street-name' : undefined;
    map.addLayer({ id: 'outside', type: 'fill', source: 'outside', paint: { 'fill-color': theme === 'day' ? '#1a2145' : '#03050f', 'fill-opacity': theme === 'day' ? 0.32 : 0.58 } }, under);
    map.addLayer({ id: 'outside-hatch', type: 'fill', source: 'outside', paint: { 'fill-pattern': 'hatch' } }, under);
    map.addLayer({ id: 'next-fill', type: 'fill', source: 'next', paint: { 'fill-color': theme === 'day' ? '#ffffff' : '#a9b8ff', 'fill-opacity': theme === 'day' ? 0.28 : 0.08 } }, under);
    map.addLayer({ id: 'edge-glow', type: 'line', source: 'edge', paint: { 'line-color': EDGE, 'line-width': 14, 'line-blur': 12, 'line-opacity': theme === 'day' ? 0.55 : 0.7 } });
    map.addLayer({ id: 'edge-case', type: 'line', source: 'edge', layout: { 'line-join': 'round' }, paint: { 'line-color': theme === 'day' ? '#10162f' : '#0a0e24', 'line-width': 6 } });
    map.addLayer({ id: 'edge', type: 'line', source: 'edge', layout: { 'line-join': 'round' }, paint: { 'line-color': EDGE, 'line-width': 3.5 } });
    map.addLayer({ id: 'next', type: 'line', source: 'next', layout: { 'line-join': 'round' }, paint: { 'line-color': theme === 'day' ? '#10162f' : '#ffffff', 'line-width': 2, 'line-dasharray': [2, 2], 'line-opacity': 0.75 } });
    const colour = ['match', ['get', 'side'], 'hunter', SIDE.hunter[theme], SIDE.runner[theme]] as never;
    map.addLayer({ id: 'tracks', type: 'line', source: 'trails', filter: ['==', ['get', 'kind'], 'track'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': colour, 'line-width': 3, 'line-opacity': 0.65 } });
    map.addLayer({ id: 'ping-trail', type: 'line', source: 'trails', filter: ['==', ['get', 'kind'], 'pings'], layout: { 'line-cap': 'round' }, paint: { 'line-color': colour, 'line-width': 2.5, 'line-dasharray': [0.1, 2.2], 'line-opacity': 0.8 } });
    this.ready = true;
    this.zoneDrawn = '';
    this.drawTrails();
  }

  // ---- zone --------------------------------------------------------------------

  setZone(base: Zone | null, live: ZoneState | null = null, clock: () => number = net.now) {
    this.base = base;
    this.live = live;
    this.clock = clock;
    this.zoneDrawn = '';
  }

  private drawZone() {
    const { base, live } = this;
    if (!base) {
      if (this.zoneDrawn === 'none') return;
      this.zoneDrawn = 'none';
      for (const id of ['outside', 'edge', 'next']) this.source(id).setData(EMPTY);
      return;
    }
    const now = this.clock();
    const k = live && circleAt(live, now);
    // Skip frames where the edge has not visibly moved.
    const key = k ? `${live!.stage}:${k.r.toFixed(1)}:${k.c.lat.toFixed(6)}:${k.c.lng.toFixed(6)}` : 'base';
    if (key === this.zoneDrawn) return;
    this.zoneDrawn = key;
    const edge = ring(k ? zoneRing(base, k) : baseRing(base));
    this.source('outside').setData(polygon(edge.length > 3 ? [WORLD, edge] : [WORLD]));
    this.source('edge').setData(edge.length > 3 ? polygon([edge]) : EMPTY);
    const more = live && live.stages > 0 && now < live.end;
    const next = more ? ring(zoneRing(base, live.to)) : [];
    this.source('next').setData(next.length > 3 ? polygon([next]) : EMPTY);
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
    const b = new LngLatBounds();
    for (const p of points) b.extend([p.lng, p.lat]);
    this.map.fitBounds(b, { padding: this.room(28), pitch, bearing: 0, maxZoom: 17.5, duration: instant ? 0 : 900 });
  }

  goTo(p: LatLng, zoom?: number, instant = false) {
    const m = this.room(0);
    const at = {
      center: [p.lng, p.lat] as [number, number],
      zoom: zoom ?? this.map.getZoom(),
      offset: [(m.left - m.right) / 2, (m.top - m.bottom) / 2] as [number, number],
    };
    this.map.easeTo({ ...at, duration: instant ? 0 : 700 });
  }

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
        el.innerHTML = '<i class="acc"></i><i class="cone"></i><i class="wave"></i><b></b><span></span>';
        const marker = new Marker({ element: el }).setLngLat([pip.lng, pip.lat]).addTo(this.map);
        s = { marker, el, pip, from: pip, at: pip, since: 0 };
        this.pips.set(pip.id, s);
        this.paintPip(s, null);
        continue;
      }
      const before = s.pip;
      if (before.lat !== pip.lat || before.lng !== pip.lng) {
        // Live players glide. A ping, or a leap no one could run, lands where it is.
        const jump = pip.kind === 'ping' || pip.kind === 'drop' || distance(s.at, pip) > 150;
        s.from = jump ? pip : s.at;
        s.since = t;
      }
      s.pip = pip;
      this.paintPip(s, before);
    }
  }

  private paintPip({ el, pip }: Shown, before: Pip | null) {
    const dot = el.children[3] as HTMLElement;
    const tag = el.children[4] as HTMLElement;
    const initial = pip.kind === 'me' || pip.kind === 'drop' ? '' : [...(pip.label ?? '')][0]?.toUpperCase() ?? '';
    if (dot.textContent !== initial) dot.textContent = initial;
    const text = [pip.label, pip.note].filter(Boolean).join(' · ');
    if (tag.textContent !== text) tag.textContent = text;
    el.classList.toggle('exposed', !!pip.exposed);
    el.style.setProperty('--fresh', String(pip.fresh ?? 1));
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
    if (!this.ready) return;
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
      this.corners = points.map((p) => {
        const el = document.createElement('div');
        el.className = `handle handle-${kind}`;
        el.dataset.kind = kind;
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

  // ---- every frame -----------------------------------------------------------------------

  private draw() {
    if (this.ready) this.drawZone();
    const t = performance.now();
    const scale = this.pips.size ? 1 / this.metresPerPixel() : 0;
    for (const s of this.pips.values()) {
      const k = Math.min(1, (t - s.since) / (s.pip.kind === 'me' ? GLIDE / 2 : GLIDE));
      const at = k >= 1 ? s.pip : lerpLatLng(s.from, s.pip, k);
      if (at.lat !== s.at.lat || at.lng !== s.at.lng) {
        s.at = { lat: at.lat, lng: at.lng };
        s.marker.setLngLat([at.lng, at.lat]);
      }
      if (s.pip.acc) {
        const px = `${Math.round(Math.min(600, s.pip.acc * 2 * scale))}px`;
        if (s.el.style.getPropertyValue('--acc') !== px) s.el.style.setProperty('--acc', px);
      }
    }
  }

  private metresPerPixel() {
    const c = this.center;
    const a = this.map.project([c.lng, c.lat]);
    const e = offset(c, 100, 90);
    const b = this.map.project([e.lng, e.lat]);
    return 100 / Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
  }
}

/** Diagonal stripes for out of bounds, so it reads as closed without relying on colour. */
function hatch(theme: Theme) {
  const n = 24;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = n;
  const g = canvas.getContext('2d')!;
  g.strokeStyle = theme === 'day' ? 'rgba(16,22,47,.16)' : 'rgba(150,168,255,.10)';
  g.lineWidth = 4;
  for (const o of [-n, 0, n]) {
    g.beginPath();
    g.moveTo(o - 4, n + 4);
    g.lineTo(o + n + 4, -4);
    g.stroke();
  }
  return g.getImageData(0, 0, n, n);
}

