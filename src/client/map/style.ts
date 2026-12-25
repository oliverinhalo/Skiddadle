import type { StyleSpecification } from 'maplibre-gl';

export type Theme = 'day' | 'night';

const INK = {
  day: {
    ground: '#e8ecf4', built: '#e2e7f1', green: '#cbe8d3', wood: '#b9dfc4', sand: '#f3ead2',
    water: '#b4d6f5', waterLine: '#a3caee', pitch: '#bfe3c9',
    road: '#ffffff', roadMain: '#ffffff', casing: '#d0d7e6', path: '#ffffff', rail: '#c3cbdc',
    building: '#d3daea', buildingTop: '#dbe1ee', label: '#4a5578', halo: '#f2f5fa', place: '#10162f', waterLabel: '#4f83b5',
  },
  night: {
    ground: '#0f1430', built: '#121839', green: '#13343a', wood: '#123039', sand: '#2a2a3d',
    water: '#081d44', waterLine: '#0b2757', pitch: '#174047',
    road: '#2a3463', roadMain: '#3a4680', casing: '#0a0e24', path: '#28315c', rail: '#262e54',
    building: '#1f2850', buildingTop: '#252f5c', label: '#9aa6d3', halo: '#0f1430', place: '#e6eaff', waterLabel: '#5d8fd1',
  },
};

type Stops = (number | [number, number])[];
const width = (...stops: [number, number][]) =>
  ['interpolate', ['exponential', 1.6], ['zoom'], ...(stops.flat() as Stops)] as unknown as number;

/** Our own look over OpenFreeMap's free vector tiles: no key, no quota. */
export function mapStyle(theme: Theme): StyleSpecification {
  const c = INK[theme];
  const name = ['coalesce', ['get', 'name:latin'], ['get', 'name']] as unknown as string;
  const cls = (...v: string[]) => ['match', ['get', 'class'], v, true, false] as never;
  const src = 'osm';
  const major = ['motorway', 'trunk', 'primary'];
  const mid = ['secondary', 'tertiary'];
  const minor = ['minor', 'service', 'track', 'busway'];
  const round = { 'line-cap': 'round', 'line-join': 'round' } as const;

  return {
    version: 8,
    sources: { [src]: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    light: { anchor: 'viewport', color: '#ffffff', intensity: theme === 'day' ? 0.25 : 0.35 },
    layers: [
      { id: 'ground', type: 'background', paint: { 'background-color': c.ground } },
      { id: 'built', type: 'fill', source: src, 'source-layer': 'landuse', filter: cls('residential', 'commercial', 'industrial', 'retail'), paint: { 'fill-color': c.built } },
      { id: 'grass', type: 'fill', source: src, 'source-layer': 'landcover', filter: cls('grass', 'farmland', 'wetland'), paint: { 'fill-color': c.green, 'fill-opacity': 0.8 } },
      { id: 'sand', type: 'fill', source: src, 'source-layer': 'landcover', filter: cls('sand'), paint: { 'fill-color': c.sand } },
      { id: 'park', type: 'fill', source: src, 'source-layer': 'park', paint: { 'fill-color': c.green } },
      { id: 'cemetery', type: 'fill', source: src, 'source-layer': 'landuse', filter: cls('cemetery', 'playground', 'zoo'), paint: { 'fill-color': c.green } },
      { id: 'wood', type: 'fill', source: src, 'source-layer': 'landcover', filter: cls('wood'), paint: { 'fill-color': c.wood, 'fill-opacity': 0.8 } },
      { id: 'pitch', type: 'fill', source: src, 'source-layer': 'landuse', filter: cls('pitch', 'track', 'stadium'), paint: { 'fill-color': c.pitch } },
      { id: 'water', type: 'fill', source: src, 'source-layer': 'water', filter: ['!=', ['get', 'brunnel'], 'tunnel'], paint: { 'fill-color': c.water } },
      { id: 'waterway', type: 'line', source: src, 'source-layer': 'waterway', filter: ['!=', ['get', 'brunnel'], 'tunnel'], layout: round, paint: { 'line-color': c.waterLine, 'line-width': width([12, 1], [18, 6]) } },
      { id: 'pier', type: 'fill', source: src, 'source-layer': 'transportation', filter: ['all', ['==', ['geometry-type'], 'Polygon'], cls('pier', 'path')], paint: { 'fill-color': c.path } },
      { id: 'rail', type: 'line', source: src, 'source-layer': 'transportation', filter: cls('rail', 'transit'), paint: { 'line-color': c.rail, 'line-width': width([13, 0.6], [18, 3]) } },
      { id: 'path', type: 'line', source: src, 'source-layer': 'transportation', minzoom: 13.5, filter: ['all', ['==', ['geometry-type'], 'LineString'], cls('path')], layout: round, paint: { 'line-color': c.path, 'line-width': width([14, 0.8], [18, 4]), 'line-opacity': theme === 'day' ? 0.95 : 0.9 } },
      { id: 'minor-case', type: 'line', source: src, 'source-layer': 'transportation', minzoom: 14, filter: cls(...minor), layout: round, paint: { 'line-color': c.casing, 'line-width': width([14, 2.5], [18, 15]) } },
      { id: 'mid-case', type: 'line', source: src, 'source-layer': 'transportation', minzoom: 11, filter: cls(...mid), layout: round, paint: { 'line-color': c.casing, 'line-width': width([11, 1.5], [14, 5], [18, 22]) } },
      { id: 'major-case', type: 'line', source: src, 'source-layer': 'transportation', minzoom: 7, filter: cls(...major), layout: round, paint: { 'line-color': c.casing, 'line-width': width([7, 1], [14, 7.5], [18, 28]) } },
      { id: 'minor', type: 'line', source: src, 'source-layer': 'transportation', minzoom: 12.5, filter: cls(...minor), layout: round, paint: { 'line-color': c.road, 'line-width': width([12.5, 0.6], [14, 1.7], [18, 12.5]) } },
      { id: 'mid', type: 'line', source: src, 'source-layer': 'transportation', minzoom: 10, filter: cls(...mid), layout: round, paint: { 'line-color': c.road, 'line-width': width([10, 0.6], [14, 3.8], [18, 19]) } },
      { id: 'major', type: 'line', source: src, 'source-layer': 'transportation', minzoom: 6, filter: cls(...major), layout: round, paint: { 'line-color': c.roadMain, 'line-width': width([6, 0.6], [14, 5.8], [18, 24]) } },
      {
        id: 'buildings', type: 'fill-extrusion', source: src, 'source-layer': 'building', minzoom: 14,
        filter: ['!=', ['get', 'hide_3d'], true],
        paint: {
          'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 6], 0, c.building, 40, c.buildingTop],
          'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 14, 0, 15, ['*', 0.7, ['coalesce', ['get', 'render_height'], 6]]],
          'fill-extrusion-base': ['interpolate', ['linear'], ['zoom'], 14, 0, 15, ['*', 0.7, ['coalesce', ['get', 'render_min_height'], 0]]],
          'fill-extrusion-opacity': theme === 'day' ? 0.85 : 0.9,
        },
      },
      {
        id: 'water-name', type: 'symbol', source: src, 'source-layer': 'water_name', minzoom: 12,
        layout: { 'text-field': name, 'text-font': ['Noto Sans Italic'], 'text-size': 12, 'text-max-width': 6 },
        paint: { 'text-color': c.waterLabel, 'text-halo-color': c.water, 'text-halo-width': 1 },
      },
      {
        id: 'street-name', type: 'symbol', source: src, 'source-layer': 'transportation_name', minzoom: 14.5,
        layout: { 'symbol-placement': 'line', 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': width([14, 10], [18, 13]), 'symbol-spacing': 320 },
        paint: { 'text-color': c.label, 'text-halo-color': c.halo, 'text-halo-width': 1.4 },
      },
      {
        id: 'spot-name', type: 'symbol', source: src, 'source-layer': 'poi', minzoom: 15.5,
        filter: ['all', ['<=', ['coalesce', ['get', 'rank'], 99], 12], cls('park', 'attraction', 'museum', 'school', 'college', 'stadium', 'railway', 'library', 'place_of_worship', 'castle', 'playground')],
        layout: { 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-max-width': 7, 'text-padding': 12 },
        paint: { 'text-color': c.label, 'text-halo-color': c.halo, 'text-halo-width': 1.4 },
      },
      {
        id: 'place-name', type: 'symbol', source: src, 'source-layer': 'place', maxzoom: 15.5,
        filter: cls('city', 'town', 'village', 'suburb', 'quarter', 'neighbourhood', 'country'),
        layout: {
          'text-field': name, 'text-font': ['Noto Sans Bold'], 'text-max-width': 7, 'text-padding': 14,
          'text-size': ['match', ['get', 'class'], 'country', 15, 'city', 16, 'town', 14, 12],
          'symbol-sort-key': ['coalesce', ['get', 'rank'], 99],
        },
        paint: { 'text-color': c.place, 'text-halo-color': c.halo, 'text-halo-width': 1.6 },
      },
    ],
  };
}
