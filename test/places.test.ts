import { expect, it } from 'vitest';
import { findPlaces } from '../src/server/places';

const photon = { features: [{ properties: { name: 'Hyde Park', city: 'London', country: 'United Kingdom', extent: [-0.175, 51.513, -0.151, 51.502] }, geometry: { coordinates: [-0.162, 51.507] } }] };
const nominatim = [{ name: 'Hyde Park', display_name: 'Hyde Park, London, United Kingdom', lat: '51.5', lon: '-0.16', boundingbox: ['51.502', '51.513', '-0.175', '-0.151'] }];
const asked: string[] = [];
const answers = (first: () => Response, second: () => Response) => (async (url: string) => {
  asked.push(url);
  return url.includes('photon') ? first() : second();
}) as unknown as typeof fetch;
const down = () => {
  throw new TypeError('connection lost');
};

it('reads both search services the same way', async () => {
  const a = await findPlaces('hyde park', null, answers(() => Response.json(photon), down));
  const b = await findPlaces('hyde park', null, answers(down, () => Response.json(nominatim)));
  expect(a).toEqual(b);
  expect(a![0]).toMatchObject({ name: 'Hyde Park', where: 'London, United Kingdom', lat: 51.5075 });
  expect(a![0].radius).toBeGreaterThan(500);
  expect(a![0].radius).toBeLessThan(900);
});

it('says so when both are down, and never passes on an exact position', async () => {
  asked.length = 0;
  const busy = () => new Response('', { status: 503 });
  expect(await findPlaces('x', { lat: 51.50731, lng: -0.16571 }, answers(busy, busy))).toBeNull();
  expect(asked).toHaveLength(2);
  expect(asked.join()).not.toMatch(/507|165/);
});
