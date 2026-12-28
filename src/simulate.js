import { pointAt } from './network.js';
import { plannedSeconds } from './eta.js';
import { Tracker } from './tracker.js';

/** Small seeded random generator, so every run can be repeated. */
export function random(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  return next;
}

/** A made-up city: roads on a bent grid, with bus routes that share the busy ones. */
export function sampleCity() {
  const at = (c, r) => [
    17.4 + r * 0.0085 + 0.0016 * Math.sin(c * 1.3 + r * 0.4),
    78.4 + c * 0.0092 + 0.0018 * Math.sin(r * 1.1 + c * 0.7),
  ];
  const names = ['Lake', 'Market', 'Fort', 'Station', 'College', 'Garden', 'Mill', 'Temple', 'Library', 'Museum'];
  const kinds = ['Road', 'Gate', 'Cross', 'Circle', 'Colony', 'Bridge', 'Park', 'Bazaar'];
  const routes = {
    1: [[0, 3], [9, 3]],
    2: [[0, 1], [3, 1], [3, 3], [7, 3], [7, 6]],
    5: [[4, 0], [4, 7]],
    8: [[1, 7], [1, 3], [6, 3], [6, 0]],
    12: [[0, 5], [5, 5], [5, 2], [9, 2]],
    20: [[2, 0], [2, 6], [8, 6], [8, 1]],
    31: [[9, 7], [4, 7], [4, 4], [0, 4]],
  };
  const t = { routes: [], trips: [], stops: [], stop_times: [], shapes: [] };
  const stops = new Set();
  for (const [name, corners] of Object.entries(routes)) {
    t.routes.push({ route_id: `R${name}`, route_short_name: name });
    const path = [corners[0]];
    for (const [c, r] of corners.slice(1)) {
      while (path.at(-1)[0] !== c || path.at(-1)[1] !== r) {
        const [pc, pr] = path.at(-1);
        path.push([pc + Math.sign(c - pc), pr + Math.sign(r - pr)]);
      }
    }
    for (const direction of [0, 1]) {
      const nodes = direction ? [...path].reverse() : path;
      const id = `${name}-${direction}`;
      t.trips.push({ route_id: `R${name}`, trip_id: id, direction_id: String(direction), shape_id: id });
      let seq = 0;
      for (let i = 0; i + 1 < nodes.length; i++) {
        for (let k = 0; k < 8; k++) {
          const f = k / 8;
          const [lat, lon] = at(nodes[i][0] + f * (nodes[i + 1][0] - nodes[i][0]), nodes[i][1] + f * (nodes[i + 1][1] - nodes[i][1]));
          t.shapes.push({ shape_id: id, shape_pt_sequence: seq++, shape_pt_lat: lat, shape_pt_lon: lon });
        }
      }
      const [endLat, endLon] = at(...nodes.at(-1));
      t.shapes.push({ shape_id: id, shape_pt_sequence: seq, shape_pt_lat: endLat, shape_pt_lon: endLon });
      nodes.forEach(([c, r], i) => {
        const stop = `S${c}${r}`;
        if (!stops.has(stop)) {
          stops.add(stop);
          const [lat, lon] = at(c, r);
          t.stops.push({ stop_id: stop, stop_name: `${names[(c * 3 + r) % 10]} ${kinds[(c + r * 5) % 8]}`, stop_lat: lat, stop_lon: lon });
        }
        const s = 21600 + i * 210;
        const time = [s / 3600, (s / 60) % 60, s % 60].map((v) => String(Math.floor(v)).padStart(2, '0')).join(':');
        t.stop_times.push({ trip_id: id, stop_sequence: i, stop_id: stop, arrival_time: time, departure_time: time });
      });
    }
  }
  return t;
}

/**
 * One simulated bus. It drives its pattern with uneven traffic and stops, and reports noisy GPS
 * at uneven intervals. `truth` keeps what really happened, for scoring.
 */
export function simulateBus(network, rand, { id, start, duration, noise = 12, interval = 20, pattern = pickPattern(network, rand) }) {
  const { line, stops } = pattern;
  let along = rand() * line.length * 0.5;
  const traffic = Math.exp(0.25 * rand.normal()); // this bus is slower or faster than planned
  let local = 0;
  let wait = 0;
  let nextStop = stops.findIndex((s) => s.along > along);
  let nextPing = start + rand() * interval;
  const truth = { id, pattern, arrivals: new Map() };
  const pings = [];
  let errX = 0;
  let errY = 0;
  const DT = 2;
  for (let time = start; time < start + duration && along < line.length; time += DT) {
    if (wait > 0) wait -= DT;
    else {
      local = 0.97 * local + 0.08 * rand.normal();
      const planned = 20 / Math.max(0.5, plannedSeconds(pattern, along, along + 20));
      along += DT * planned * 1.25 * traffic * Math.exp(local); // faster while moving, to make up for stops
      while (nextStop >= 0 && nextStop < stops.length && stops[nextStop].along <= along) {
        truth.arrivals.set(nextStop++, time);
        wait = 5 + rand() * 25;
      }
      if (rand() < 0.004) wait = 20 + rand() * 60; // traffic light
    }
    if (time >= nextPing) {
      nextPing = time + interval * (0.6 + 0.8 * rand());
      // Real GPS error drifts slowly instead of jumping about.
      errX = 0.8 * errX + 0.6 * noise * rand.normal();
      errY = 0.8 * errY + 0.6 * noise * rand.normal();
      if (rand() < 0.08) continue; // lost ping
      const glitch = rand() < 0.01 ? 400 : 0;
      const [x, y] = pointAt(line, along);
      const [lat, lon] = network.proj.toLatLon(x + errX + glitch, y + errY);
      pings.push({ id, lat, lon, time, along });
    }
  }
  return { truth, pings };
}

export function pickPattern(network, rand) {
  const usable = network.patterns.filter((p) => p.hasShape && p.line.length > 3000);
  if (!usable.length) throw new Error('No pattern in this GTFS has a shape longer than 3 km');
  let r = rand() * usable.reduce((s, p) => s + p.trips, 0);
  return usable.find((p) => (r -= p.trips) <= 0) ?? usable.at(-1);
}

/** Simulates buses on a network and scores the tracker against what really happened. */
export function evaluate(network, { buses = 200, minutes = 20, seed = 1, noise = 12, interval = 20, options = {} } = {}) {
  const rand = random(seed);
  const start = 1_700_000_000;
  const byAfter = [3, 5, 10, 15].filter((m) => m <= minutes).map((after) => ({ after, buses: 0, matched: 0, right: 0, ambiguous: 0 }));
  const etaErrors = [];
  const flatErrors = [];
  const stops = { real: 0, found: 0, listed: 0, onRoute: 0 };
  let inRange = 0;
  for (let i = 0; i < buses; i++) {
    const { truth, pings } = simulateBus(network, rand, { id: `bus-${i}`, start, duration: minutes * 60 + 1800, noise, interval });
    const tracker = new Tracker(network, options);
    let k = 0;
    for (const row of byAfter) {
      const now = start + row.after * 60;
      while (k < pings.length && pings[k].time <= now) tracker.add(pings[k++]);
      if (!pings[k]) continue; // reached the end of its route
      const [bus] = tracker.buses(now);
      if (!bus) continue;
      row.buses++;
      const same = (c) => c.routeId === truth.pattern.route.id && c.direction === truth.pattern.direction;
      if (bus.status === 'ambiguous') row.ambiguous++;
      if (bus.status === 'matched') {
        row.matched++;
        if (same(bus)) row.right++;
      }
      // Calls the bus really made in the next 15 minutes, against the ones the tracker listed.
      const calls = new Map();
      for (const [n, t] of truth.arrivals) {
        const { id: stop } = truth.pattern.stops[n];
        if (t > now && t <= now + 900 && !calls.has(stop)) calls.set(stop, t);
      }
      stops.real += calls.size;
      const all = new Set(truth.pattern.stops.map((s) => s.id));
      for (const a of tracker.arrivalsForBus(bus.id, now)) {
        if (a.time <= now + 900) {
          stops.listed++;
          if (all.has(a.stopId)) stops.onRoute++;
        }
        const actual = calls.get(a.stopId);
        if (!actual) continue;
        stops.found++;
        etaErrors.push(Math.abs(a.time - actual));
        flatErrors.push(Math.abs(bus.time + a.distance / 4.2 - actual));
        if (actual >= a.earliest && actual <= a.latest) inRange++;
      }
    }
  }
  const median = (v) => (v.length ? Math.round(v.sort((a, b) => a - b)[v.length >> 1]) : null);
  return {
    matching: byAfter,
    arrivals: {
      upcomingCalls: stops.real,
      predicted: ratio(stops.found, stops.real),
      onTheRightRoute: ratio(stops.onRoute, stops.listed),
      medianErrorSeconds: median(etaErrors),
      fixedSpeedMedianErrorSeconds: median(flatErrors),
      insideRange: ratio(inRange, etaErrors.length),
    },
  };
}

const ratio = (a, b) => (b ? Math.round((a / b) * 1000) / 1000 : null);
