import { expect, it } from 'vitest';
import { phoneOf } from '../src/server/tell';

it('says what kind of phone it was in a few words', () => {
  const of = (rest: string) => phoneOf(`Mozilla/5.0 ${rest}`);
  expect(of('(iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1')).toBe('iPhone 18, Safari 26');
  expect(of('(iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.1 Mobile/15E148 Safari/604.1')).toBe('iPhone 26, Chrome 143');
  expect(of('(iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148')).toBe('iPhone 26');
  expect(of('(iPad; CPU OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1')).toBe('iPad 17, Safari 17');
  expect(of('(Linux; Android 16; SM-S931B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36')).toBe('Android 16, Samsung Internet 29');
  expect(of('(Android 15; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0')).toBe('Android 15, Firefox 146');
  expect(of('(Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0')).toBe('Windows, Edge 143');
  expect(of('(Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15')).toBe('Mac, Safari 26');
  expect(phoneOf('')).toBe('Something else');
});
