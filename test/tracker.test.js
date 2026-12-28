import test from 'node:test';
import assert from 'node:assert/strict';
import { Network, Tracker } from '../src/index.js';
import { pointAt } from '../src/network.js';

// Two routes share a straight 6 km road going east. After 6 km, A turns north and B turns south.
const T0 = 1_700_000_000;
function twoRoutes({ shapes = true } = {}) {
  const lat = (m) => 17 + m / 111320;
  const lon = (m) => 78 + m / (111320 * Math.cos((17 * Math.PI) / 180));
  const paths = {
    A: [[0, 0], [2000, 0], [4000, 0], [6000, 0], [6000, 2000], [6000, 4000]],
    B: [[0, 0], [2000, 0], [4000, 0], [6000, 0], [6000, -2000], [6000, -4000]],
  };
  const t = { routes: [], trips: [], stops: [], stop_times: [], shapes: [] };
  for (const [route, path] of Object.entries(paths)) {
    t.routes.push({ route_id: route, route_short_name: route });
    for (const direction of ['0', '1']) {
      const trip = route + direction;
      t.trips.push({ route_id: route, trip_id: trip, direction_id: direction, shape_id: shapes ? trip : '' });
      (direction === '0' ? path : [...path].reverse()).forEach(([x, y], i) => {
        const id = `${x},${y}`;
        if (!t.stops.some((s) => s.stop_id === id)) t.stops.push({ stop_id: id, stop_name: id, stop_lat: lat(y), stop_lon: lon(x) });
        const time = `08:${String(i * 5).padStart(2, '0')}:00`; // 2 km in 5 minutes
        t.stop_times.push({ trip_id: trip, stop_sequence: i, stop_id: id, arrival_time: time, departure_time: time });
        if (shapes) t.shapes.push({ shape_id: trip, shape_pt_sequence: i, shape_pt_lat: lat(y), shape_pt_lon: lon(x) });
      });
    }
  }
  return new Network(t);
}
const find = (net, route, direction) => net.patterns.find((p) => p.route.id === route && p.direction === direction);

/** Drives at 20/3 m/s, the timetabled speed, with a ping every 30 s (200 m). */
function drive(net, tracker, pattern, fromM, toM, { id = 'bus', t = T0 } = {}) {
  for (let along = fromM; along <= toM; along += 200, t += 30) {
    const [lat, lon] = net.proj.toLatLon(...pointAt(pattern.line, along));
    assert.ok(tracker.add({ id, lat, lon, time: t }));
  }
  return t - 30;
}

test('says "waiting" until the bus has moved', () => {
  const net = twoRoutes();
  const tracker = new Tracker(net);
  for (let i = 0; i < 10; i++) tracker.add({ id: 'bus', lat: 17, lon: 78.01, time: T0 + i * 30 });
  assert.equal(tracker.buses(T0 + 270)[0].status, 'waiting');
});

test('on a shared road it names both routes and does not pick one', () => {
  const net = twoRoutes();
  const tracker = new Tracker(net);
  const now = drive(net, tracker, find(net, 'A', '0'), 0, 3000);
  const [bus] = tracker.buses(now);
  assert.equal(bus.status, 'ambiguous');
  assert.deepEqual(bus.candidates.map((c) => c.route + c.direction).sort(), ['A0', 'B0']);
});

test('still predicts the stops both routes share, and only those', () => {
  const net = twoRoutes();
  const tracker = new Tracker(net);
  const now = drive(net, tracker, find(net, 'A', '0'), 0, 3000);
  const [shared] = tracker.arrivals('6000,0', now);
  assert.deepEqual(shared.routes.sort(), ['A', 'B']);
  assert.ok(Math.abs(shared.time - now - 450) < 20, `3 km at 2 km per 5 min, got ${shared.time - now} s`);
  assert.deepEqual(tracker.arrivals('6000,2000', now), []);
  assert.deepEqual(tracker.arrivals('2000,0', now), [], 'already passed');
});

test('decides once the routes split', () => {
  const net = twoRoutes();
  const tracker = new Tracker(net);
  const now = drive(net, tracker, find(net, 'B', '0'), 2000, 7400);
  const [bus] = tracker.buses(now);
  assert.equal(bus.status, 'matched');
  assert.equal(bus.route, 'B');
  assert.equal(bus.direction, '0');
});

test('tells the two directions of one road apart', () => {
  const net = twoRoutes();
  const tracker = new Tracker(net);
  const now = drive(net, tracker, find(net, 'A', '1'), 1000, 7000);
  const [bus] = tracker.buses(now);
  assert.equal(bus.status, 'matched');
  assert.equal(bus.route + bus.direction, 'A1');
});

test('follows a bus that turns round at the terminus', () => {
  const net = twoRoutes();
  const tracker = new Tracker(net);
  const t = drive(net, tracker, find(net, 'A', '0'), 7000, 10000);
  const now = drive(net, tracker, find(net, 'A', '1'), 0, 3400, { t: t + 200 });
  const [bus] = tracker.buses(now);
  assert.equal(bus.route + bus.direction, 'A1');
});

test('after a long trip, never shows the old direction once the bus is heading back', () => {
  const net = twoRoutes();
  const tracker = new Tracker(net);
  const t = drive(net, tracker, find(net, 'A', '0'), 0, 10000);
  assert.equal(tracker.buses(t)[0].status, 'waiting', 'the trip is over');
  const back = find(net, 'A', '1');
  let decided = null;
  for (let along = 200; along <= 3000; along += 200) {
    const now = t + 200 + along * 0.15;
    const [lat, lon] = net.proj.toLatLon(...pointAt(back.line, along));
    tracker.add({ id: 'bus', lat, lon, time: now });
    const [bus] = tracker.buses(now);
    if (bus.status !== 'matched') continue;
    assert.equal(bus.direction, '1', `${along} m into the return trip`);
    decided ??= along;
  }
  assert.ok(decided <= 2000, `took ${decided} m to see the new direction`);
});

test('a vehicle away from every line is off route', () => {
  const net = twoRoutes();
  const tracker = new Tracker(net);
  for (let i = 0; i < 20; i++) tracker.add({ id: 'van', lat: 17.01 + i * 0.002, lon: 78.02, time: T0 + i * 30 });
  assert.equal(tracker.buses(T0 + 570)[0].status, 'off_route');
});

test('works without shapes', () => {
  const net = twoRoutes({ shapes: false });
  const tracker = new Tracker(net);
  const now = drive(net, tracker, find(net, 'B', '0'), 2000, 7400);
  assert.equal(tracker.buses(now)[0].route, 'B');
});

test('trusts a route the feed already states', () => {
  const net = twoRoutes();
  const tracker = new Tracker(net);
  const line = find(net, 'A', '0').line;
  for (let i = 0; i < 12; i++) {
    const [lat, lon] = net.proj.toLatLon(...pointAt(line, i * 200));
    tracker.add({ id: 'bus', lat, lon, time: T0 + i * 30, routeId: 'B' });
  }
  const [bus] = tracker.buses(T0 + 330);
  assert.equal(bus.status, 'matched');
  assert.equal(bus.route, 'B');
});

test('a bus running late gets later arrival times', () => {
  const net = twoRoutes();
  const seconds = (gap) => {
    const tracker = new Tracker(net);
    let t = T0;
    for (let along = 0; along <= 3000; along += 200, t += gap) {
      const [lat, lon] = net.proj.toLatLon(...pointAt(find(net, 'A', '0').line, along));
      tracker.add({ id: 'bus', lat, lon, time: t });
    }
    return tracker.arrivals('6000,0', t - gap)[0].time - (t - gap);
  };
  assert.ok(seconds(60) > seconds(30) * 1.2);
});

test('an old position goes from live to delayed to stale, and then gives no arrivals', () => {
  const net = twoRoutes();
  const tracker = new Tracker(net);
  const now = drive(net, tracker, find(net, 'A', '0'), 0, 3000);
  const at = (age) => tracker.buses(now + age)[0].freshness;
  assert.deepEqual([at(30), at(200), at(400)], ['live', 'delayed', 'stale']);
  assert.equal(tracker.arrivals('6000,0', now + 200).length, 1);
  assert.equal(tracker.arrivals('6000,0', now + 400).length, 0);
  assert.equal(tracker.buses(now + 4000).length, 0, 'forgotten in the end');
});

test('notices when the whole feed freezes', () => {
  const net = twoRoutes();
  const tracker = new Tracker(net);
  assert.equal(tracker.health(T0).frozen, true);
  const now = drive(net, tracker, find(net, 'A', '0'), 0, 1000);
  assert.equal(tracker.health(now + 60).frozen, false);
  assert.equal(tracker.health(now + 600).frozen, true);
});

test('ignores bad pings', () => {
  const tracker = new Tracker(twoRoutes());
  const good = { id: 'bus', lat: 17, lon: 78, time: T0 };
  assert.equal(tracker.add(good), true);
  assert.equal(tracker.add(good), false, 'repeat');
  assert.equal(tracker.add({ ...good, time: T0 - 10 }), false, 'out of order');
  assert.equal(tracker.add({ ...good, time: T0 + 500 }, T0 + 20), false, 'from the future');
  assert.equal(tracker.add({ ...good, lat: 0, lon: 0, time: T0 + 10 }), false, 'null island');
  assert.equal(tracker.add({ ...good, lat: NaN, time: T0 + 10 }), false, 'not a number');
  assert.equal(tracker.add({ ...good, lat: 18, time: T0 + 10 }), false, 'impossible jump');
  assert.equal(tracker.buses(T0 + 10)[0].lat, 17);
});

test('recovers when the old position was the wrong one', () => {
  const tracker = new Tracker(twoRoutes());
  tracker.add({ id: 'bus', lat: 18, lon: 78, time: T0 });
  for (let i = 1; i <= 3; i++) tracker.add({ id: 'bus', lat: 17, lon: 78, time: T0 + i * 10 });
  assert.equal(tracker.buses(T0 + 30)[0].lat, 17);
});
