import type { Theme } from '../map/style';

/**
 * The home screen's backdrop: a little city where a game plays itself.
 * Runners scatter along the streets, hunters work from pings, the zone closes.
 */
interface Node { x: number; y: number; to: number[] }
interface Agent {
  hunter: boolean;
  at: number;
  next: number;
  t: number;
  x: number;
  y: number;
  trail: [number, number][];
  flash: number;
}

const COLOURS = {
  day: { ground: '#dfe5f0', block: '#eef1f7', park: '#cbe8d3', water: '#b4d6f5', road: '#ffffff', hunter: '#f5333f', runner: '#1f5bff', out: 'rgba(26,33,69,.30)', case: '#10162f' },
  night: { ground: '#0c1024', block: '#161d42', park: '#13343a', water: '#081d44', road: '#2a3463', hunter: '#ff5a5f', runner: '#5c8dff', out: 'rgba(3,5,15,.62)', case: '#0a0e24' },
};
const ROUND = 26;

export function startChase(canvas: HTMLCanvasElement, theme: () => Theme): () => void {
  const g = canvas.getContext('2d')!;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let w = 0, h = 0, frame = 0, last = performance.now(), clock = 0, nextPing = 2.5;
  let nodes: Node[] = [];
  let cols = 0, rows = 0;
  let blocks: { p: [number, number][]; kind: 'block' | 'park' | 'water' }[] = [];
  let agents: Agent[] = [];
  let pings: { x: number; y: number; age: number }[] = [];
  let zone = { x: 0, y: 0, r0: 0, r1: 0 };
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

  function build() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    seed = 11;
    const cell = Math.max(64, Math.min(104, w / 7));
    cols = Math.ceil(w / cell) + 3;
    rows = Math.ceil(h / cell) + 3;
    nodes = [];
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        // A gentle bend and some jitter keep it from looking like graph paper.
        const bend = Math.sin((j / rows) * 3.1) * cell * 0.55;
        nodes.push({
          x: (i - 1) * cell + bend + (rnd() - 0.5) * cell * 0.34,
          y: (j - 1) * cell + Math.sin((i / cols) * 4) * cell * 0.3 + (rnd() - 0.5) * cell * 0.34,
          to: [],
        });
      }
    }
    const id = (i: number, j: number) => j * cols + i;
    blocks = [];
    const parkAt = [Math.floor(cols * 0.55), Math.floor(rows * 0.5)];
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        if (i + 1 < cols) link(id(i, j), id(i + 1, j));
        if (j + 1 < rows) link(id(i, j), id(i, j + 1));
        if (i + 1 < cols && j + 1 < rows) {
          const q = [id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)].map((n) => nodes[n]);
          const inPark = Math.abs(i - parkAt[0]) < 1.5 && Math.abs(j - parkAt[1]) < 1;
          blocks.push({
            p: q.map((n) => [n.x, n.y]),
            kind: inPark ? 'park' : rnd() < 0.07 ? 'park' : rnd() < 0.03 ? 'water' : 'block',
          });
        }
      }
    }
    reset();
  }
  function link(a: number, b: number) {
    nodes[a].to.push(b);
    nodes[b].to.push(a);
  }

  function reset() {
    clock = 0;
    nextPing = 2.5;
    pings = [];
    const reach = Math.min(w, h * 1.25) * 0.5;
    zone = { x: w / 2, y: h / 2, r0: reach * 0.94, r1: reach * 0.3 };
    const inside = nodes.map((_, i) => i).filter((i) => out(nodes[i].x, nodes[i].y, zone.r0 * 0.85) < 0);
    agents = Array.from({ length: Math.min(9, inside.length) }, (_, i) => {
      const at = inside[Math.floor(rnd() * inside.length)];
      return { hunter: i < 2, at, next: nodes[at].to[0], t: 0, x: nodes[at].x, y: nodes[at].y, trail: [], flash: 0 };
    });
  }

  const radius = () => {
    const p = Math.min(1, Math.max(0, (clock - 3) / (ROUND - 7)));
    // Closes in three moves, like the real thing.
    const step = Math.floor(p * 3);
    const part = Math.min(1, Math.max(0, (p * 3 - step - 0.35) / 0.65));
    return zone.r0 + (zone.r1 - zone.r0) * Math.min(1, (step + part * part * (3 - 2 * part)) / 3);
  };
  const out = (x: number, y: number, r: number) => Math.hypot(x - zone.x, y - zone.y) - r;

  function choose(a: Agent) {
    const r = radius();
    const foes = agents.filter((b) => b.hunter !== a.hunter);
    let best = nodes[a.at].to[0], score = -Infinity;
    for (const n of nodes[a.at].to) {
      const { x, y } = nodes[n];
      let s = rnd() * 46 - Math.max(0, out(x, y, r - 14)) * 5;
      if (n === a.next) s -= 24;
      const near = Math.min(...foes.map((f) => Math.hypot(f.x - x, f.y - y)), 999);
      s += a.hunter ? -near : Math.min(near, 150) * 1.3;
      if (s > score) {
        score = s;
        best = n;
      }
    }
    return best;
  }

  function step(dt: number) {
    clock += dt;
    for (const a of agents) {
      const from = nodes[a.at], to = nodes[a.next];
      const len = Math.hypot(to.x - from.x, to.y - from.y) || 1;
      a.t += (dt * (a.hunter ? 47 : 40)) / len;
      if (a.t >= 1) {
        const came = a.at;
        a.at = a.next;
        a.next = came;
        a.next = choose(a);
        a.t = 0;
      }
      const p = nodes[a.at], q = nodes[a.next];
      a.x = p.x + (q.x - p.x) * a.t;
      a.y = p.y + (q.y - p.y) * a.t;
      a.flash = Math.max(0, a.flash - dt);
      const end = a.trail[a.trail.length - 1];
      if (!end || Math.hypot(end[0] - a.x, end[1] - a.y) > 5) a.trail.push([a.x, a.y]);
      if (a.trail.length > 16) a.trail.shift();
    }
    if (clock > 3) {
      for (const r of agents) {
        if (r.hunter || !agents.some((b) => b.hunter && Math.hypot(b.x - r.x, b.y - r.y) < 9)) continue;
        r.hunter = true;
        r.flash = 0.9;
        r.trail = [];
      }
    }
    if ((nextPing -= dt) <= 0) {
      nextPing = 3.4;
      for (const a of agents) if (!a.hunter) pings.push({ x: a.x, y: a.y, age: 0 });
    }
    pings = pings.filter((p) => (p.age += dt) < 3.2);
    if (clock > ROUND || !agents.some((a) => !a.hunter)) if (clock > 8) reset();
  }

  function draw() {
    const c = COLOURS[theme()];
    g.fillStyle = c.ground;
    g.fillRect(0, 0, w, h);
    g.lineJoin = 'round';
    for (const b of blocks) {
      g.beginPath();
      b.p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.closePath();
      g.fillStyle = c[b.kind];
      g.fill();
    }
    g.strokeStyle = c.road;
    g.lineWidth = 8;
    g.beginPath();
    nodes.forEach((n, i) => {
      for (const j of n.to) {
        if (j < i) continue;
        g.moveTo(n.x, n.y);
        g.lineTo(nodes[j].x, nodes[j].y);
      }
    });
    g.stroke();

    const r = radius();
    g.fillStyle = c.out;
    g.beginPath();
    g.rect(0, 0, w, h);
    g.arc(zone.x, zone.y, r, 0, Math.PI * 2, true);
    g.fill();
    g.lineWidth = 6;
    g.strokeStyle = c.case;
    g.beginPath();
    g.arc(zone.x, zone.y, r, 0, Math.PI * 2);
    g.stroke();
    g.lineWidth = 3;
    g.strokeStyle = '#ffc400';
    g.stroke();

    for (const p of pings) {
      g.strokeStyle = c.runner;
      for (const lag of [0, 0.35]) {
        const k = (p.age - lag) / 1.5;
        if (k <= 0 || k >= 1) continue;
        g.globalAlpha = 1 - k;
        g.lineWidth = 2.5;
        g.beginPath();
        g.arc(p.x, p.y, 6 + k * 38, 0, Math.PI * 2);
        g.stroke();
      }
    }
    for (const a of agents) {
      const colour = a.hunter ? c.hunter : c.runner;
      g.strokeStyle = colour;
      g.lineCap = 'round';
      a.trail.forEach(([x, y], i) => {
        if (!i) return;
        g.globalAlpha = (i / a.trail.length) * 0.5;
        g.lineWidth = 2 + (i / a.trail.length) * 5;
        g.beginPath();
        g.moveTo(...a.trail[i - 1]);
        g.lineTo(x, y);
        g.stroke();
      });
      g.globalAlpha = 1;
      if (a.flash) {
        g.globalAlpha = a.flash;
        g.fillStyle = c.hunter;
        g.beginPath();
        g.arc(a.x, a.y, 10 + (0.9 - a.flash) * 46, 0, Math.PI * 2);
        g.fill();
        g.globalAlpha = 1;
      }
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(a.x, a.y, 9.5, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = colour;
      g.beginPath();
      g.arc(a.x, a.y, 6.5, 0, Math.PI * 2);
      g.fill();
    }
    g.globalAlpha = 1;
  }

  function loop(t: number) {
    frame = requestAnimationFrame(loop);
    const dt = Math.min(0.05, (t - last) / 1000);
    last = t;
    if (!still) step(dt);
    draw();
  }

  const resize = new ResizeObserver(() => {
    build();
    // Start mid-scene, so there is something to see straight away.
    for (let i = 0; i < 90; i++) step(0.05);
    draw();
  });
  resize.observe(canvas);
  frame = requestAnimationFrame(loop);
  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
  };
}
