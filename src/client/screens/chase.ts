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
  day: { paper: '#ffffff', block: '#fff3d6', built: '#a39c93', park: '#ffd873', wood: '#8fd19b', water: '#6cc3ee', road: '#ffffff', kerb: '#b8a48b', hunter: '#ff5a1f', runner: '#111111', course: '#c4007a' },
  night: { paper: '#0e0e0e', block: '#1f1e1a', built: '#3a3832', park: '#4a3f14', wood: '#17402a', water: '#0f4a6e', road: '#45413a', kerb: '#0e0e0e', hunter: '#ff5a1f', runner: '#ffffff', course: '#ff5cbc' },
};
const ROUND = 26;

export function startChase(canvas: HTMLCanvasElement, theme: () => Theme): () => void {
  const g = canvas.getContext('2d')!;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // The streets never move, so they are drawn once and kept.
  const city = document.createElement('canvas');
  const streets = city.getContext('2d')!;
  let cityTheme: Theme | null = null;
  let w = 0, h = 0, dpr = 1, frame = 0, last = performance.now(), clock = 0, nextPing = 2.5;
  let nodes: Node[] = [];
  let cols = 0, rows = 0;
  let blocks: { p: [number, number][]; kind: 'block' | 'park' | 'wood' | 'water'; built: [number, number][] | null }[] = [];
  let agents: Agent[] = [];
  let pings: { x: number; y: number; age: number }[] = [];
  let zone = { x: 0, y: 0, r0: 0, r1: 0 };
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

  function build() {
    dpr = Math.min(2, devicePixelRatio || 1);
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    for (const [c, on] of [[canvas, g], [city, streets]] as const) {
      c.width = w * dpr;
      c.height = h * dpr;
      on.setTransform(dpr, 0, 0, dpr, 0, 0);
      on.lineCap = on.lineJoin = 'round';
    }
    cityTheme = null;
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
          const kind = inPark ? (rnd() < 0.4 ? 'wood' : 'park') : rnd() < 0.09 ? 'park' : rnd() < 0.05 ? 'water' : 'block';
          const mid = [(q[0].x + q[2].x) / 2, (q[0].y + q[2].y) / 2];
          const k = 0.45 + rnd() * 0.2;
          // Each block is built up on one side, so the corners stay open like real streets.
          const lean = [(rnd() - 0.5) * 12, (rnd() - 0.5) * 12];
          blocks.push({
            p: q.map((n) => [n.x, n.y]),
            kind,
            built: kind === 'block'
              ? q.map((n) => [mid[0] + (n.x - mid[0]) * k + lean[0], mid[1] + (n.y - mid[1]) * k + lean[1]])
              : null,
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
    const reach = Math.min(w, h) * 0.5;
    zone = { x: w / 2, y: h / 2, r0: reach * 0.92, r1: reach * 0.4 };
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

  const disc = (x: number, y: number, r: number) => {
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
  };

  function drawCity(c: (typeof COLOURS)[Theme]) {
    const g = streets;
    const area = (p: [number, number][], fill: string) => {
      g.beginPath();
      p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.closePath();
      g.fillStyle = fill;
      g.fill();
    };
    g.fillStyle = c.paper;
    g.fillRect(0, 0, w, h);
    for (const b of blocks) {
      area(b.p, c[b.kind]);
      if (b.built) area(b.built, c.built);
    }
    g.beginPath();
    nodes.forEach((n, i) => {
      for (const j of n.to) {
        if (j < i) continue;
        g.moveTo(n.x, n.y);
        g.lineTo(nodes[j].x, nodes[j].y);
      }
    });
    g.strokeStyle = c.kerb;
    g.lineWidth = 11;
    g.stroke();
    g.strokeStyle = c.road;
    g.lineWidth = 9;
    g.stroke();
  }

  function draw() {
    if (!canvas.width || !canvas.height) return;
    const c = COLOURS[theme()];
    const r = radius();
    if (cityTheme !== theme()) drawCity(c);
    cityTheme = theme();
    g.globalAlpha = 1;
    g.lineCap = 'round';
    // Dot for dot, so that it stays sharp.
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(city, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Out of bounds, the map fades back to paper, as it does in a game.
    g.beginPath();
    g.rect(0, 0, w, h);
    g.arc(zone.x, zone.y, r, 0, Math.PI * 2, true);
    g.globalAlpha = 0.78;
    g.fillStyle = c.paper;
    g.fill('evenodd');
    g.globalAlpha = 1;

    disc(zone.x, zone.y, r);
    g.lineWidth = 9;
    g.strokeStyle = c.paper;
    g.stroke();
    g.lineWidth = 4.5;
    g.strokeStyle = c.course;
    g.stroke();

    for (const p of pings) {
      const k = Math.min(1, p.age / 0.5);
      g.globalAlpha = Math.max(0, 1 - p.age / 3.2);
      g.strokeStyle = c.runner;
      g.lineWidth = 3;
      disc(p.x, p.y, 30 - 18 * k * (2 - k));
      g.stroke();
    }
    for (const a of agents) {
      const colour = a.hunter ? c.hunter : c.runner;
      g.strokeStyle = colour;
      g.lineCap = 'butt';
      a.trail.forEach(([x, y], i) => {
        if (!i) return;
        g.globalAlpha = i / a.trail.length;
        g.lineWidth = 3;
        g.beginPath();
        g.moveTo(...a.trail[i - 1]);
        g.lineTo(x, y);
        g.stroke();
      });
      g.globalAlpha = 1;
      const size = 8 + a.flash * 16;
      for (const [grow, fill] of [[3, c.paper], [0, colour]] as const) {
        g.fillStyle = fill;
        if (a.hunter) g.fillRect(a.x - size - grow, a.y - size - grow, (size + grow) * 2, (size + grow) * 2);
        else {
          disc(a.x, a.y, size + grow);
          g.fill();
        }
      }
    }
  }

  function loop(t: number) {
    // Nothing moves behind an open sheet, or for anyone who asked for less motion.
    frame = home.querySelector('dialog') || still ? 0 : requestAnimationFrame(loop);
    // Some screens ask for twice as many frames as anyone could see here.
    if (t - last < 10) return;
    const dt = Math.min(0.05, (t - last) / 1000);
    last = t;
    if (!still) step(dt);
    draw();
  }
  const wake = () => {
    frame ||= requestAnimationFrame(loop);
  };

  const resize = new ResizeObserver(() => {
    build();
    // Start mid-scene, so there is something to see straight away.
    for (let i = 0; i < 90; i++) step(0.05);
    draw();
  });
  resize.observe(canvas);
  // A sheet has gone, or the colours have changed.
  const home = canvas.closest('main')!;
  const changes = new MutationObserver(wake);
  changes.observe(home, { childList: true, subtree: true });
  changes.observe(document.documentElement, { attributeFilter: ['data-theme'] });
  wake();
  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    changes.disconnect();
  };
}
