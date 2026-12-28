import { projection, dist, nearestOnSegment } from './geo.js';

const CELL = 200; // metres
const key = (cx, cy) => cx * 1e6 + cy;

/** "25:10:00" to seconds. GTFS times may run past 24:00. Blank gives null. */
export function parseTime(s) {
  const m = /^\s*(\d+):(\d\d):(\d\d)\s*$/.exec(s ?? '');
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null;
}

/**
 * The bus network, ready for matching. Trips that share a route, direction, line and stop
 * list are merged into one "pattern", so a timetable of 45,000 trips becomes a few thousand.
 *
 * `tables` holds GTFS rows as objects of strings: routes, trips, stops, stop_times, and
 * optionally shapes.
 */
export class Network {
  constructor(tables) {
    const located = tables.stops.filter((s) => s.stop_lat && s.stop_lon);
    if (!located.length) throw new Error('GTFS has no stops with coordinates');
    this.proj = projection(located.reduce((sum, s) => sum + +s.stop_lat, 0) / located.length);

    this.stops = new Map();
    for (const s of located) {
      const [x, y] = this.proj.toXY(+s.stop_lat, +s.stop_lon);
      this.stops.set(s.stop_id, { id: s.stop_id, name: s.stop_name || s.stop_id, lat: +s.stop_lat, lon: +s.stop_lon, x, y });
    }
    this.routes = new Map(
      tables.routes.map((r) => [r.route_id, { id: r.route_id, name: r.route_short_name || r.route_long_name || r.route_id }]),
    );
    this.patterns = this.#buildPatterns(tables);
    this.patternsByStop = new Map();
    for (const p of this.patterns) {
      for (const s of p.stops) {
        if (!this.patternsByStop.has(s.id)) this.patternsByStop.set(s.id, new Set());
        this.patternsByStop.get(s.id).add(p);
      }
    }
    this.#indexSegments();
  }

  #buildPatterns({ trips, stop_times, shapes = [] }) {
    const shapeRows = new Map();
    for (const r of shapes) {
      if (!shapeRows.has(r.shape_id)) shapeRows.set(r.shape_id, []);
      shapeRows.get(r.shape_id).push([+r.shape_pt_sequence, +r.shape_pt_lat, +r.shape_pt_lon]);
    }
    const lines = new Map();
    for (const [id, rows] of shapeRows) {
      rows.sort((a, b) => a[0] - b[0]);
      lines.set(id, makeLine(rows.map(([, lat, lon]) => this.proj.toXY(lat, lon))));
    }

    const calls = new Map();
    for (const r of stop_times) {
      if (!this.stops.has(r.stop_id)) continue;
      if (!calls.has(r.trip_id)) calls.set(r.trip_id, []);
      calls.get(r.trip_id).push([+r.stop_sequence, r.stop_id, parseTime(r.arrival_time) ?? parseTime(r.departure_time)]);
    }

    this.patternOfTrip = new Map();
    const byKey = new Map();
    for (const t of trips) {
      const c = calls.get(t.trip_id);
      if (!c || c.length < 2 || !this.routes.has(t.route_id)) continue;
      c.sort((a, b) => a[0] - b[0]);
      const direction = t.direction_id || '';
      const k = JSON.stringify([t.route_id, direction, t.shape_id || '', c.map((x) => x[1])]);
      const seen = byKey.get(k);
      if (seen) {
        seen.trips++;
        this.patternOfTrip.set(t.trip_id, seen);
        continue;
      }
      const stops = c.map((x) => this.stops.get(x[1]));
      const shape = lines.get(t.shape_id);
      const line = shape?.length > 0 ? shape : makeLine(stops.map((s) => [s.x, s.y]));
      if (!line.length) continue;
      const pattern = {
        index: byKey.size,
        route: this.routes.get(t.route_id),
        direction,
        headsign: t.trip_headsign || stops.at(-1).name,
        hasShape: line === shape,
        line,
        stops: placeStops(line, stops, c.map((x) => x[2])),
        trips: 1,
      };
      byKey.set(k, pattern);
      this.patternOfTrip.set(t.trip_id, pattern);
    }
    return [...byKey.values()];
  }

  /** Grid of line segments, so a GPS fix is only compared with lines that pass near it. */
  #indexSegments() {
    this.grid = new Map();
    this.uniqueLines = [];
    const seen = new Map();
    for (const p of this.patterns) {
      if (seen.has(p.line)) {
        p.lineIndex = seen.get(p.line);
        this.uniqueLines[p.lineIndex].patterns.push(p);
        continue;
      }
      p.lineIndex = this.uniqueLines.length;
      seen.set(p.line, p.lineIndex);
      this.uniqueLines.push({ line: p.line, patterns: [p] });
      const { xs, ys } = p.line;
      for (let i = 0; i + 1 < xs.length; i++) {
        const steps = Math.ceil(dist(xs[i], ys[i], xs[i + 1], ys[i + 1]) / (CELL / 4)) || 1;
        let last;
        for (let s = 0; s <= steps; s++) {
          const f = s / steps;
          const k = key(
            Math.floor((xs[i] + f * (xs[i + 1] - xs[i])) / CELL),
            Math.floor((ys[i] + f * (ys[i + 1] - ys[i])) / CELL),
          );
          if (k === last) continue;
          last = k;
          if (!this.grid.has(k)) this.grid.set(k, []);
          this.grid.get(k).push(p.lineIndex, i);
        }
      }
    }
  }

  /**
   * Every place a point could sit on every nearby line: Map of line index to [{ along, d }].
   * A line that passes twice (a loop, or out and back along one road) gives several places.
   */
  locate(x, y, radius) {
    const segments = new Map();
    const reach = radius + CELL / 4; // a segment can clip a cell corner between samples
    for (let cx = Math.floor((x - reach) / CELL); cx <= Math.floor((x + reach) / CELL); cx++) {
      for (let cy = Math.floor((y - reach) / CELL); cy <= Math.floor((y + reach) / CELL); cy++) {
        const cell = this.grid.get(key(cx, cy));
        if (!cell) continue;
        for (let i = 0; i < cell.length; i += 2) {
          if (!segments.has(cell[i])) segments.set(cell[i], new Set());
          segments.get(cell[i]).add(cell[i + 1]);
        }
      }
    }
    const out = new Map();
    for (const [li, segs] of segments) {
      const places = placesOnLine(this.uniqueLines[li].line, [...segs].sort((a, b) => a - b), x, y, radius);
      if (places.length) out.set(li, places);
    }
    return out;
  }
}

function placesOnLine({ xs, ys, cum }, segs, x, y, radius) {
  const places = [];
  let lastSeg = -Infinity;
  for (const i of segs) {
    const { d, t } = nearestOnSegment(x, y, xs[i], ys[i], xs[i + 1], ys[i + 1]);
    if (d > radius) continue;
    const along = cum[i] + t * (cum[i + 1] - cum[i]);
    const prev = places.at(-1);
    // Neighbouring segments describe one place, unless the line turned back on itself.
    if (prev && i === lastSeg + 1 && along - prev.along < radius) {
      if (d < prev.d) Object.assign(prev, { along, d });
    } else places.push({ along, d });
    lastSeg = i;
  }
  return places;
}

function makeLine(points) {
  const xs = [];
  const ys = [];
  const cum = [];
  for (const [x, y] of points) {
    const n = xs.length;
    const step = n ? dist(xs[n - 1], ys[n - 1], x, y) : 0;
    if (n && step === 0) continue;
    xs.push(x);
    ys.push(y);
    cum.push(n ? cum[n - 1] + step : 0);
  }
  return { xs, ys, cum, length: cum.at(-1) ?? 0 };
}

export function pointAt({ xs, ys, cum, length }, along) {
  const a = Math.max(0, Math.min(length, along));
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= a) lo = mid;
    else hi = mid;
  }
  const f = cum[hi] > cum[lo] ? (a - cum[lo]) / (cum[hi] - cum[lo]) : 0;
  return [xs[lo] + f * (xs[hi] - xs[lo]), ys[lo] + f * (ys[hi] - ys[lo])];
}

/**
 * Puts each stop at a distance along the line, keeping them in order. Dynamic programming over
 * vertices and segment feet, because the nearest point alone is wrong wherever a line doubles back.
 */
function placeStops(line, stops, times) {
  const { xs, ys, cum } = line;
  let options = stops.map((s) => {
    const all = [];
    for (let i = 0; i + 1 < xs.length; i++) {
      const { d, t } = nearestOnSegment(s.x, s.y, xs[i], ys[i], xs[i + 1], ys[i + 1]);
      all.push({ along: cum[i] + t * (cum[i + 1] - cum[i]), d });
    }
    const best = Math.min(...all.map((o) => o.d));
    return all.filter((o) => o.d <= best + 75);
  });
  let prev = null;
  for (const opts of options) {
    for (const o of opts) {
      o.cost = o.d;
      if (!prev) continue;
      let from = null;
      for (const q of prev) if (q.along <= o.along + 1 && (!from || q.cost < from.cost)) from = q;
      // Out of order: allowed when the data leaves no choice, but expensive.
      o.cost += from ? from.cost : 1e5 + Math.min(...prev.map((q) => q.cost));
      o.from = from ?? prev.reduce((a, b) => (b.cost < a.cost ? b : a));
    }
    prev = opts;
  }
  let node = prev.reduce((a, b) => (b.cost < a.cost ? b : a));
  const along = [];
  for (; node; node = node.from) along.unshift(node.along);
  for (let i = 1; i < along.length; i++) along[i] = Math.max(along[i], along[i - 1]);
  return stops.map((s, i) => ({ id: s.id, along: along[i], time: times[i] }));
}
