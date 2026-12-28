import { serverSource, simulatedSource } from './sources.js';

const $ = (id) => document.getElementById(id);
const canvas = $('map');
const ctx = canvas.getContext('2d');
const source = (await serverSource()) ?? simulatedSource();
const { stops, lines } = source.map;

$('about').textContent = source.simulated
  ? `A made-up city with simulated buses, running ${source.speed} times faster than real life. Only their GPS is known; the routes are worked out.`
  : 'Routes are worked out from GPS positions. Times are estimates.';
for (const name of [...new Set(stops.map((s) => s.name))].sort()) $('stops').append(new Option(name));

// World coordinates: x to the east, y to the south, in degrees of latitude.
const squash = Math.cos((stops[0].lat * Math.PI) / 180);
const world = ([lat, lon]) => [lon * squash, -lat];
const roads = lines.map((l) => l.map(world));
for (const s of stops) [s.x, s.y] = world([s.lat, s.lon]);
let view = null; // { x, y: centre, scale: pixels per unit }
let buses = [];
let selected = null;

function fit() {
  const xs = stops.map((s) => s.x).sort((a, b) => a - b);
  const ys = stops.map((s) => s.y).sort((a, b) => a - b);
  const span = (v) => [v[Math.floor(v.length * 0.01)], v[Math.ceil(v.length * 0.99) - 1]];
  const [x0, x1] = span(xs);
  const [y0, y1] = span(ys);
  view = {
    x: (x0 + x1) / 2,
    y: (y0 + y1) / 2,
    scale: 0.86 * Math.min(canvas.clientWidth / (x1 - x0 || 1), canvas.clientHeight / (y1 - y0 || 1)),
  };
}
const toScreen = (x, y) => [(x - view.x) * view.scale + canvas.clientWidth / 2, (y - view.y) * view.scale + canvas.clientHeight / 2];

let queued = false;
function draw() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    paint();
  });
}

function paint() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const ratio = devicePixelRatio;
  if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
  }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  // Canvas needs resolved colours, and light-dark() only resolves on a real property.
  const color = Object.fromEntries(['known', 'unsure', 'unknown'].map((c) => [c, getComputedStyle(document.querySelector(`#legend .${c}`)).backgroundColor]));
  const ink = getComputedStyle(document.body).color;
  const panel = getComputedStyle(document.querySelector('aside')).backgroundColor;

  ctx.strokeStyle = color.unknown;
  ctx.globalAlpha = 0.4;
  ctx.lineWidth = roads.length > 200 ? 1 : 4;
  ctx.lineJoin = ctx.lineCap = 'round';
  ctx.beginPath();
  for (const road of roads) road.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](...toScreen(x, y)));
  ctx.stroke();
  ctx.globalAlpha = 1;

  const visible = stops.map((s) => [s, ...toScreen(s.x, s.y)]).filter(([, x, y]) => x > -20 && y > -20 && x < w + 20 && y < h + 20);
  for (const [s, x, y] of visible) {
    if (visible.length > 400 && s !== selected) continue;
    ctx.beginPath();
    ctx.arc(x, y, s === selected ? 8 : 4, 0, 7);
    ctx.fillStyle = s === selected ? ink : panel;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1.5;
    ctx.fill();
    ctx.stroke();
  }

  ctx.font = '600 12px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const b of buses) {
    const [x, y] = toScreen(...world([b.lat, b.lon]));
    if (x < -40 || y < -40 || x > w + 40 || y > h + 40) continue;
    const label = b.status === 'matched' ? b.route : b.status === 'ambiguous' ? '?' : '';
    const width = Math.max(label ? 22 : 12, ctx.measureText(label).width + 12);
    const height = label ? 20 : 12;
    ctx.globalAlpha = b.freshness === 'live' ? 1 : 0.45;
    ctx.fillStyle = color[b.status === 'matched' ? 'known' : b.status === 'ambiguous' ? 'unsure' : 'unknown'];
    ctx.beginPath();
    ctx.roundRect(x - width / 2, y - height / 2, width, height, height / 2);
    ctx.fill();
    ctx.fillStyle = panel;
    ctx.fillText(label, x, y + 0.5);
  }
  ctx.globalAlpha = 1;
  if (selected) {
    const [x, y] = toScreen(selected.x, selected.y);
    ctx.fillStyle = ink;
    ctx.fillText(selected.name, x, y - 20);
  }
}

const minutes = (seconds) => (seconds < 60 ? 'Due' : `${Math.round(seconds / 60)} min`);
const ago = (s) => (s < 60 ? `${Math.round(s)} s ago` : `${Math.round(s / 60)} min ago`);

function line(className, text) {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

async function showArrivals() {
  if (!selected) {
    $('arrivals').replaceChildren(Object.assign(document.createElement('li'), { className: 'empty', textContent: 'Choose a stop to see its next buses.' }));
    return;
  }
  const stop = selected;
  const { now, arrivals } = await source.arrivals(stop.id);
  if (stop !== selected) return; // another stop was chosen meanwhile
  $('heading').textContent = `Next buses at ${stop.name}`;
  const items = arrivals.map((a) => {
    const li = document.createElement('li');
    const names = a.routes.length > 3 ? `${a.routes.slice(0, 3).join(', ')} or ${a.routes.length - 3} more` : a.routes.join(' or ');
    const from = Math.max(0, Math.round((a.earliest - now) / 60));
    const to = Math.max(from + 1, Math.round((a.latest - now) / 60));
    li.append(
      line('route', names),
      line('due', minutes(a.time - now)),
      line('detail', `${a.routes.length === 1 ? `Towards ${a.headsign}. ` : ''}Likely ${from} to ${to} min. Seen ${ago(a.age)}.`),
    );
    return li;
  });
  if (!items.length) items.push(Object.assign(document.createElement('li'), { className: 'empty', textContent: 'No tracked bus is on its way here right now.' }));
  $('arrivals').replaceChildren(...items);
}

async function refresh() {
  try {
    const state = await source.buses();
    buses = state.buses;
    const { health } = state;
    const counts = { matched: health.matched, ambiguous: health.ambiguous, other: health.off_route + health.waiting };
    for (const el of document.querySelectorAll('[data-count]')) el.textContent = counts[el.dataset.count];
    const problem = state.feedError
      ? 'The position feed cannot be reached. Buses shown may be out of date.'
      : health.frozen
        ? health.newestAge === null ? 'No buses have reported yet.' : `No bus has reported since ${ago(health.newestAge)}. The feed may be frozen.`
        : '';
    $('notice').textContent = problem;
    $('notice').hidden = !problem;
    await showArrivals();
  } catch {
    $('notice').textContent = 'Lost contact with busping. Trying again.';
    $('notice').hidden = false;
  }
  draw();
  setTimeout(refresh, source.simulated ? 500 : 5000);
}

function select(stop) {
  selected = stop;
  $('stop').value = stop?.name ?? '';
  showArrivals();
  draw();
}

$('stop').addEventListener('change', (e) => {
  const wanted = e.target.value.trim().toLowerCase();
  const stop = stops.find((s) => s.name.toLowerCase() === wanted) ?? (wanted && stops.find((s) => s.name.toLowerCase().includes(wanted)));
  if (!stop) return;
  view.x = stop.x;
  view.y = stop.y;
  select(stop);
});

// Drag to pan, pinch or wheel to zoom, tap to choose a stop.
const pointers = new Map();
let travelled = 0;
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  if (!pointers.size) travelled = 0;
  pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
});
canvas.addEventListener('pointermove', (e) => {
  const old = pointers.get(e.pointerId);
  if (!old) return;
  const before = [...pointers.values()];
  pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
  const after = [...pointers.values()];
  travelled += Math.hypot(e.offsetX - old[0], e.offsetY - old[1]);
  if (after.length === 2) {
    const gap = ([a, b]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    zoom(gap(after) / (gap(before) || 1), (after[0][0] + after[1][0]) / 2, (after[0][1] + after[1][1]) / 2);
  }
  view.x -= (e.offsetX - old[0]) / after.length / view.scale;
  view.y -= (e.offsetY - old[1]) / after.length / view.scale;
  draw();
});
const release = (e) => {
  if (!pointers.delete(e.pointerId) || e.type === 'pointercancel' || travelled > 8) return;
  let best = null;
  for (const s of stops) {
    const [x, y] = toScreen(s.x, s.y);
    const d = Math.hypot(x - e.offsetX, y - e.offsetY);
    if (d < 24 && (!best || d < best.d)) best = { s, d };
  }
  if (best) select(best.s);
};
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  zoom(Math.exp(-e.deltaY * 0.0015), e.offsetX, e.offsetY);
  draw();
}, { passive: false });

function zoom(factor, px, py) {
  const dx = px - canvas.clientWidth / 2;
  const dy = py - canvas.clientHeight / 2;
  const scale = Math.max(200, Math.min(5e6, view.scale * factor));
  view.x += dx / view.scale - dx / scale;
  view.y += dy / view.scale - dy / scale;
  view.scale = scale;
}

fit();
new ResizeObserver(draw).observe(canvas);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', draw);
if (source.simulated) select(stops.find((s) => s.id === 'S53') ?? stops[0]);
refresh();
