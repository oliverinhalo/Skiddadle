import { type LatLng, toXY } from '../../shared/geo';
import type { Replay, StateMsg } from '../../shared/protocol';
import { baseRing, zoneCenter, zoneRing } from '../../shared/zone';
import { objectiveVerdict } from '../objectives';
import { clock, metres } from '../ui/format';

const W = 1080;
const H = 1350;
const EDGE = 60;
const FONT = '"Archivo Variable", system-ui, sans-serif';
const C = { paper: '#ffffff', ink: '#111111', hunter: '#ff5a1f', course: '#c4007a', ground: '#fff3d6', soft: '#666666' };

/**
 * A picture of the game to send round afterwards. It shows the shape of the chase
 * and no streets or place names, so it does not say where anyone was.
 */
export async function drawPoster({ game, players }: StateMsg, replay: Replay): Promise<Blob | null> {
  await document.fonts.load(`900 100px ${FONT}`);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d')!;
  /** Writes one line, shrinking it if it would not fit. Returns its size. */
  const write = (text: string, x: number, y: number, size: number, weight: number, colour: string, room: number) => {
    g.font = `${weight} ${size}px ${FONT}`;
    const fits = Math.min(size, (size * room) / g.measureText(text).width);
    g.font = `${weight} ${fits}px ${FONT}`;
    g.fillStyle = colour;
    g.fillText(text, x, y);
    return fits;
  };

  const hunters = game.winner === 'hunters';
  const [banner, on] = hunters ? [C.hunter, C.ink] : [C.ink, C.paper];
  g.fillStyle = C.paper;
  g.fillRect(0, 0, W, H);
  g.fillStyle = banner;
  g.fillRect(0, 0, W, 300);
  write(hunters ? 'Hunters win' : 'Runners win', EDGE, 180, 170, 900, on, W - EDGE * 2);
  const runners = players.filter((p) => p.startRole === 'runner');
  const free = runners.filter((p) => p.caughtAt === null).length;
  write(
    objectiveVerdict(game, players) ?? (hunters ? `All ${runners.length} caught in ${clock(game.endedAt - game.startedAt)}` : `${free} of ${runners.length} got away`),
    EDGE, 250, 46, 600, on, W - EDGE * 2,
  );

  // The course, fitted to the space left for it.
  const box = { x: EDGE, y: 350, w: W - EDGE * 2, h: 740 };
  const base = replay.plan.base;
  const mid = zoneCenter(base);
  const outline = baseRing(base).map((p) => toXY(p, mid));
  const xs = outline.map((p) => p.x), ys = outline.map((p) => p.y);
  const [left, right, low, high] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const k = Math.min(box.w / (right - left), box.h / (high - low)) * 0.96;
  const at = (p: LatLng): [number, number] => {
    const { x, y } = toXY(p, mid);
    return [box.x + box.w / 2 + (x - (left + right) / 2) * k, box.y + box.h / 2 - (y - (low + high) / 2) * k];
  };
  const trace = (points: LatLng[], closed: boolean) => {
    g.beginPath();
    points.forEach((p, i) => (i ? g.lineTo(...at(p)) : g.moveTo(...at(p))));
    if (closed) g.closePath();
  };
  g.lineJoin = g.lineCap = 'round';
  g.save();
  g.beginPath();
  g.rect(0, 300, W, 840);
  g.clip();
  trace(baseRing(base), true);
  g.fillStyle = C.ground;
  g.fill();
  g.strokeStyle = C.course;
  g.lineWidth = 9;
  g.stroke();
  g.lineWidth = 3;
  g.setLineDash([14, 12]);
  for (const circle of replay.plan.circles.slice(1)) {
    const ring = zoneRing(base, circle);
    if (ring.length < 3) continue;
    trace(ring, true);
    g.stroke();
  }
  g.setLineDash([]);

  for (const side of ['runner', 'hunter'] as const) {
    for (const p of players) {
      const track = replay.tracks[p.id];
      if (!track) continue;
      const hunting = (t: number) => p.startRole === 'hunter' || (p.caughtAt !== null && t >= p.caughtAt);
      const leg = track.filter((s) => hunting(s[0]) === (side === 'hunter')).map((s) => ({ lat: s[1], lng: s[2] }));
      if (leg.length < 2) continue;
      trace(leg, false);
      g.strokeStyle = C.paper;
      g.lineWidth = 12;
      g.stroke();
      g.strokeStyle = side === 'hunter' ? C.hunter : C.ink;
      g.lineWidth = 6;
      g.stroke();
    }
  }
  // A cross where each runner was caught, and a dot where the rest were still standing.
  for (const p of runners) {
    const track = replay.tracks[p.id];
    if (!track?.length) continue;
    const last = track.findLast((s) => p.caughtAt === null || s[0] <= p.caughtAt) ?? track[0];
    const [x, y] = at({ lat: last[1], lng: last[2] });
    g.beginPath();
    if (p.caughtAt === null) g.arc(x, y, 15, 0, Math.PI * 2);
    else {
      g.moveTo(x - 15, y - 15);
      g.lineTo(x + 15, y + 15);
      g.moveTo(x + 15, y - 15);
      g.lineTo(x - 15, y + 15);
    }
    g.strokeStyle = C.paper;
    g.lineWidth = 20;
    g.stroke();
    g.strokeStyle = p.caughtAt === null ? C.ink : C.course;
    g.lineWidth = 9;
    g.stroke();
    if (p.caughtAt === null) {
      g.fillStyle = C.ink;
      g.fill();
    }
  }
  g.restore();

  const best = [...players].sort((a, b) => b.distance - a.distance)[0];
  const facts: [string, string][] = [
    [clock(game.endedAt - game.startedAt), 'played'],
    [String(players.filter((p) => p.startRole !== 'out').length), 'players'],
    [metres(Math.max(right - left, high - low)), 'wide'],
  ];
  if (best?.distance > 0) facts.push([metres(best.distance), `run by ${best.name}`]);
  const cell = (W - EDGE * 2) / facts.length;
  facts.forEach(([big, small], i) => {
    write(big, EDGE + i * cell, 1200, 62, 850, C.ink, cell - 24);
    write(small, EDGE + i * cell, 1238, 28, 500, C.soft, cell - 24);
  });
  write('Skiddadle', EDGE, 1310, 38, 900, C.ink, 400);
  g.textAlign = 'right';
  write(location.host, W - EDGE, 1310, 30, 500, C.soft, 560);
  return new Promise((done) => canvas.toBlob(done, 'image/png'));
}
