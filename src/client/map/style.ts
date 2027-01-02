import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import type { Look, Skin, Theme } from './skin';
import { SPOTS, spotInk } from './spots';

/**
 * Simple is a quiet map, so that the zone and the people on it are what stands out: pale land, soft greens, white roads with a
 * thin edge, and buildings hardly darker than the ground. Detailed is closer to the maps on people's phones, with more colour
 * and the places themselves. Bold is for bright sun and for tired eyes: dark edges, and nothing in between.
 * Everyone here is on foot, so paths are drawn more clearly than on a map for drivers.
 */
export const INK = {
  simple: {
    day: {
      ground: '#f4f2ed', built: '#efece6', green: '#dbebc8', park: '#cde6b7', wood: '#b9d9a3', sand: '#f3e7c6',
      water: '#a5d7ef', waterLine: '#84c4e3', pitch: '#bfdfa9',
      road: '#ffffff', roadMain: '#ffeab0', casing: '#d3cdc1', mainCasing: '#e3bf62', path: '#726349', pathCase: '#fffdf8', rail: '#bdb7ae',
      building: '#e4dfd6', buildingTop: '#d8d2c7',
      label: '#5f5b55', halo: '#ffffff', place: '#1f1f22', waterLabel: '#1b587c', parkLabel: '#3b6b2c',
    },
    night: {
      ground: '#212327', built: '#25282c', green: '#22322a', park: '#23392c', wood: '#1c3b29', sand: '#37342b',
      water: '#14334d', waterLine: '#225073', pitch: '#2a4a36',
      road: '#4a4e56', roadMain: '#696d76', casing: '#17191c', mainCasing: '#17191c', path: '#aaa598', pathCase: '#1b1d20', rail: '#50545a',
      building: '#31353b', buildingTop: '#3d424a',
      label: '#b9bcc2', halo: '#1a1c1f', place: '#ffffff', waterLabel: '#86bbdd', parkLabel: '#95c9a2',
    },
  },
  detailed: {
    day: {
      ground: '#f8f5ee', built: '#f3efe6', green: '#d4edbc', park: '#c0e8a2', wood: '#a3d785', sand: '#f8e8ba',
      water: '#8fd2f6', waterLine: '#63b9e8', pitch: '#a6dd88',
      road: '#ffffff', roadMain: '#ffd977', casing: '#d3ccbd', mainCasing: '#e9b34a', path: '#ffffff', pathCase: '#cbbd9c', rail: '#b9b3aa',
      building: '#eae4d8', buildingTop: '#dcd4c4',
      label: '#57534c', halo: '#ffffff', place: '#1f1f22', waterLabel: '#0f5780', parkLabel: '#2f6d22',
    },
    night: {
      ground: '#1e2025', built: '#23262b', green: '#1f3a2a', park: '#1f472e', wood: '#1a5231', sand: '#3d3829',
      water: '#123d63', waterLine: '#2c6c9f', pitch: '#235536',
      road: '#525863', roadMain: '#6f5d2c', casing: '#15171b', mainCasing: '#15171b', path: '#8b909a', pathCase: '#191b1f', rail: '#5c616a',
      building: '#292d33', buildingTop: '#383d46',
      label: '#cfd2d8', halo: '#17191c', place: '#ffffff', waterLabel: '#93ccf0', parkLabel: '#9fdcae',
    },
  },
  bold: {
    day: {
      ground: '#ffffff', built: '#ffffff', green: '#cdebb8', park: '#b9e39c', wood: '#93cb76', sand: '#f6e3a6',
      water: '#7fc6f3', waterLine: '#14619c', pitch: '#9fd682',
      road: '#ffffff', roadMain: '#ffe066', casing: '#555555', mainCasing: '#333333', path: '#3b2f1a', pathCase: '#ffffff', rail: '#6d6d6d',
      building: '#dcdcdc', buildingTop: '#c2c2c2',
      label: '#000000', halo: '#ffffff', place: '#000000', waterLabel: '#00304f', parkLabel: '#0e4408',
    },
    night: {
      ground: '#000000', built: '#000000', green: '#0b2b14', park: '#0e3a1b', wood: '#114a22', sand: '#33301f',
      water: '#07406e', waterLine: '#4ba6e6', pitch: '#145628',
      road: '#5a606a', roadMain: '#686e79', casing: '#000000', mainCasing: '#000000', path: '#fff3d1', pathCase: '#000000', rail: '#70757e',
      building: '#26292e', buildingTop: '#3b3f46',
      label: '#ffffff', halo: '#000000', place: '#ffffff', waterLabel: '#bfe3ff', parkLabel: '#bff0c8',
    },
  },
} satisfies Record<Look, Record<Theme, Record<string, string>>>;

/** The phone's own letters, as everywhere else. The map reads the weight from the first name, which is of no real font. */
const face = (weight: string) => [`Map ${weight}`, '-apple-system', 'system-ui', 'Roboto', 'sans-serif'];

type Stops = (number | [number, number])[];
const width = (...stops: [number, number][]) =>
  ['interpolate', ['exponential', 1.6], ['zoom'], ...(stops.flat() as Stops)] as unknown as number;

/** Our own look over OpenFreeMap's free vector tiles: no key, no quota. */
export function mapStyle({ theme, look, flat, large }: Skin): StyleSpecification {
  const c = INK[look][theme];
  /** The size of letters, and of what goes with them. */
  const size = (n: number) => (large ? n * 1.35 : n);
  const name = ['coalesce', ['get', 'name:latin'], ['get', 'name']] as unknown as string;
  const cls = (...v: string[]) => ['match', ['get', 'class'], v, true, false] as never;
  const src = 'osm';
  const major = ['motorway', 'trunk', 'primary'];
  const mid = ['secondary', 'tertiary'];
  const minor = ['minor', 'service', 'track', 'busway'];
  const paths = ['all', ['==', ['geometry-type'], 'LineString'], cls('path')] as never;
  /** Dark edges only help if they can be seen in the sun. */
  const edge = look === 'bold' ? 1.6 : 0;
  const walk = look === 'bold' ? 1.5 : 1;
  const round = { 'line-cap': 'round', 'line-join': 'round' } as const;

  const kind = ['coalesce', ['get', 'subclass'], ''];
  /** Places with a picture each, as on the maps on people's phones. The ones somebody may need in a hurry come first. */
  const spots = {
    id: 'spot-name', type: 'symbol', source: src, 'source-layer': 'poi', minzoom: 14,
    filter: ['all',
      ['in', kind, ['literal', SPOTS.flatMap((s) => s.kinds)]],
      ['any', ['in', kind, ['literal', SPOTS.filter((s) => s.useful).flatMap((s) => s.kinds)]], ['<=', ['coalesce', ['get', 'rank'], 999], ['step', ['zoom'], 12, 15, 25, 16, 80, 17, 400]]],
    ],
    layout: {
      'icon-image': ['match', kind, ...SPOTS.flatMap((s) => [s.kinds, `spot-${s.name}`]), ''], 'icon-size': size(1), 'icon-padding': 9,
      // A toilet needs no name. Its picture says it.
      'text-field': ['match', kind, SPOTS.filter((s) => s.plain).flatMap((s) => s.kinds), '', name],
      'text-font': face('Medium'), 'text-size': size(11), 'text-max-width': 7, 'text-anchor': 'top', 'text-offset': [0, 1], 'text-optional': true,
      'symbol-sort-key': ['+', ['coalesce', ['get', 'rank'], 99], ['match', kind, ...SPOTS.flatMap((s) => [s.kinds, s.useful ? -200 : 0]), 0]],
    },
    paint: {
      'text-color': ['match', kind, ...SPOTS.flatMap((s) => [s.kinds, spotInk(s.ink, theme)]), c.label],
      'text-halo-color': c.halo, 'text-halo-width': 1.4,
    },
  } as unknown as LayerSpecification;
  const tall = ['coalesce', ['get', 'render_height'], 6];
  const buildings = {
    id: 'buildings', source: src, 'source-layer': 'building', minzoom: 14, filter: ['!=', ['get', 'hide_3d'], true],
    ...(flat ? { type: 'fill', paint: { 'fill-color': c.building, 'fill-outline-color': look === 'bold' ? c.casing : c.buildingTop } } : {
      type: 'fill-extrusion',
      paint: {
        'fill-extrusion-color': ['interpolate', ['linear'], tall, 0, c.building, 40, c.buildingTop],
        'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 14, 0, 15, ['*', 0.7, tall]],
        'fill-extrusion-base': ['interpolate', ['linear'], ['zoom'], 14, 0, 15, ['*', 0.7, ['coalesce', ['get', 'render_min_height'], 0]]],
        'fill-extrusion-opacity': 1,
      },
    }),
  } as LayerSpecification;

  return {
    version: 8,
    sources: { [src]: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
    light: { anchor: 'viewport', color: '#ffffff', intensity: theme === 'day' ? 0.25 : 0.35 },
    layers: [
      { id: 'ground', type: 'background', paint: { 'background-color': c.ground } },
      { id: 'built', type: 'fill', source: src, 'source-layer': 'landuse', filter: cls('residential', 'commercial', 'industrial', 'retail'), paint: { 'fill-color': c.built } },
      { id: 'grass', type: 'fill', source: src, 'source-layer': 'landcover', filter: cls('grass', 'farmland', 'wetland'), paint: { 'fill-color': c.green, 'fill-opacity': 0.8 } },
      { id: 'sand', type: 'fill', source: src, 'source-layer': 'landcover', filter: cls('sand'), paint: { 'fill-color': c.sand } },
      { id: 'park', type: 'fill', source: src, 'source-layer': 'park', paint: { 'fill-color': c.park } },
      { id: 'cemetery', type: 'fill', source: src, 'source-layer': 'landuse', filter: cls('cemetery', 'playground', 'zoo'), paint: { 'fill-color': c.park } },
      { id: 'wood', type: 'fill', source: src, 'source-layer': 'landcover', filter: cls('wood'), paint: { 'fill-color': c.wood, 'fill-opacity': 0.8 } },
      { id: 'pitch', type: 'fill', source: src, 'source-layer': 'landuse', filter: cls('pitch', 'track', 'stadium'), paint: { 'fill-color': c.pitch } },
      { id: 'water', type: 'fill', source: src, 'source-layer': 'water', filter: ['!=', ['get', 'brunnel'], 'tunnel'], paint: { 'fill-color': c.water } },
      { id: 'shore', type: 'line', source: src, 'source-layer': 'water', filter: ['!=', ['get', 'brunnel'], 'tunnel'], paint: { 'line-color': c.waterLine, 'line-width': width([13, 0.6], [18, 2.5]) } },
      { id: 'waterway', type: 'line', source: src, 'source-layer': 'waterway', filter: ['!=', ['get', 'brunnel'], 'tunnel'], layout: round, paint: { 'line-color': c.waterLine, 'line-width': width([12, 1], [18, 6]) } },
      { id: 'pier', type: 'fill', source: src, 'source-layer': 'transportation', filter: ['all', ['==', ['geometry-type'], 'Polygon'], cls('pier', 'path')], paint: { 'fill-color': c.road } },
      { id: 'rail', type: 'line', source: src, 'source-layer': 'transportation', filter: ['all', cls('rail', 'transit'), ['!=', ['get', 'brunnel'], 'tunnel']], paint: { 'line-color': c.rail, 'line-width': width([13, 0.6], [18, 3]) } },
      { id: 'path-case', type: 'line', source: src, 'source-layer': 'transportation', minzoom: 14.5, filter: paths, layout: round, paint: { 'line-color': c.pathCase, 'line-width': look === 'detailed' ? width([14.5, 1.9], [18, 5.5]) : width([14.5, 1.8 * walk], [18, 6 * walk]) } },
      { id: 'path', type: 'line', source: src, 'source-layer': 'transportation', minzoom: 13.5, filter: paths, layout: round, paint: { 'line-color': c.path, ...(look === 'detailed' ? { 'line-width': width([14, 0.9], [18, 3.6]) } : { 'line-width': width([14, 0.8 * walk], [18, 2 * walk]), 'line-dasharray': [0.1, 2.4] }) } },
      { id: 'minor-case', type: 'line', source: src, 'source-layer': 'transportation', minzoom: 14, filter: cls(...minor), layout: round, paint: { 'line-color': c.casing, 'line-width': width([14, 2.6 + edge], [18, 13.6 + edge]) } },
      { id: 'mid-case', type: 'line', source: src, 'source-layer': 'transportation', minzoom: 11, filter: cls(...mid), layout: round, paint: { 'line-color': c.casing, 'line-width': width([11, 1.5], [14, 4.8 + edge], [18, 20.4 + edge]) } },
      { id: 'major-case', type: 'line', source: src, 'source-layer': 'transportation', minzoom: 7, filter: cls(...major), layout: round, paint: { 'line-color': c.mainCasing, 'line-width': width([7, 1], [14, 6.8 + edge], [18, 25.6 + edge]) } },
      { id: 'minor', type: 'line', source: src, 'source-layer': 'transportation', minzoom: 12.5, filter: cls(...minor), layout: round, paint: { 'line-color': c.road, 'line-width': width([12.5, 0.6], [14, 1.7], [18, 12.5]) } },
      { id: 'mid', type: 'line', source: src, 'source-layer': 'transportation', minzoom: 10, filter: cls(...mid), layout: round, paint: { 'line-color': c.road, 'line-width': width([10, 0.6], [14, 3.8], [18, 19]) } },
      { id: 'major', type: 'line', source: src, 'source-layer': 'transportation', minzoom: 6, filter: cls(...major), layout: round, paint: { 'line-color': c.roadMain, 'line-width': width([6, 0.6], [14, 5.8], [18, 24]) } },
      buildings,
      {
        id: 'water-name', type: 'symbol', source: src, 'source-layer': 'water_name', minzoom: 12,
        layout: { 'text-field': name, 'text-font': face('Medium Italic'), 'text-size': size(12.5), 'text-max-width': 6 },
        paint: { 'text-color': c.waterLabel, 'text-halo-color': c.water, 'text-halo-width': 1 },
      },
      {
        id: 'street-name', type: 'symbol', source: src, 'source-layer': 'transportation_name', minzoom: 14.5,
        layout: { 'symbol-placement': 'line', 'text-field': name, 'text-font': face('Medium'), 'text-size': width([14, size(10.5)], [18, size(13.5)]), 'symbol-spacing': 320 },
        paint: { 'text-color': c.label, 'text-halo-color': c.halo, 'text-halo-width': 1.4 },
      },
      look === 'detailed' ? spots : {
        id: 'spot-name', type: 'symbol', source: src, 'source-layer': 'poi', minzoom: 15.5,
        filter: ['all', ['<=', ['coalesce', ['get', 'rank'], 99], 12], cls('park', 'attraction', 'museum', 'school', 'college', 'stadium', 'railway', 'library', 'place_of_worship', 'castle', 'playground')],
        layout: { 'text-field': name, 'text-font': face('Medium'), 'text-size': size(11.5), 'text-max-width': 7, 'text-padding': 12 },
        paint: { 'text-color': ['match', ['get', 'class'], 'park', c.parkLabel, c.label], 'text-halo-color': c.halo, 'text-halo-width': 1.4 },
      },
      {
        id: 'place-name', type: 'symbol', source: src, 'source-layer': 'place', maxzoom: 15.5,
        filter: cls('city', 'town', 'village', 'suburb', 'quarter', 'neighbourhood', 'country'),
        layout: {
          'text-field': name, 'text-font': face('Semibold'), 'text-max-width': 7, 'text-padding': 14,
          'text-size': ['match', ['get', 'class'], 'country', size(15), 'city', size(16), 'town', size(14), size(12)],
          'symbol-sort-key': ['coalesce', ['get', 'rank'], 99],
        },
        paint: { 'text-color': c.place, 'text-halo-color': c.halo, 'text-halo-width': 1.6 },
      },
    ],
  };
}
