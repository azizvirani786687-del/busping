import { Network, Tracker } from '../src/index.js';
import { random, sampleCity, simulateBus } from '../src/simulate.js';

/** Live data from `busping serve`, or null when the page is hosted without a server. */
export async function serverSource() {
  const get = async (path) => {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  const map = await get('/api/network').catch(() => null);
  if (!map) return null;
  return {
    simulated: false,
    map,
    buses: () => get('/api/buses'),
    arrivals: (stop) => get(`/api/arrivals?stop=${encodeURIComponent(stop)}`),
  };
}

/** A made-up city whose buses are simulated right here in the browser. */
export function simulatedSource({ fleet = 26, speed = 6 } = {}) {
  const network = new Network(sampleCity());
  const tracker = new Tracker(network);
  const rand = random(Math.floor(Math.random() * 1e9));
  const began = Date.now() / 1000;
  const clock = () => began + (Date.now() / 1000 - began) * speed;
  let serial = 100;
  let running = [];

  const launch = (start) => ({ next: 0, ...simulateBus(network, rand, { id: `Bus ${serial++}`, start, duration: 7200 }) });
  for (let i = 0; i < fleet; i++) running.push(launch(began - rand() * 900));

  const advance = () => {
    const now = clock();
    for (const bus of running) {
      while (bus.next < bus.pings.length && bus.pings[bus.next].time <= now) tracker.add(bus.pings[bus.next++], now);
    }
    running = running.map((bus) => (bus.next < bus.pings.length ? bus : launch(now)));
    return now;
  };
  return {
    simulated: true,
    speed,
    map: {
      stops: [...network.stops.values()],
      lines: network.uniqueLines.map(({ line }) => line.xs.map((x, i) => network.proj.toLatLon(x, line.ys[i]))),
    },
    buses: async () => {
      const now = advance();
      return { now, health: tracker.health(now), buses: tracker.buses(now) };
    },
    arrivals: async (stop) => {
      const now = advance();
      return { now, arrivals: tracker.arrivals(stop, now) };
    },
  };
}
