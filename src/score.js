import { Tracker } from './tracker.js';
import { followLine } from './matcher.js';

const AHEAD = 900; // arrivals are scored over the next 15 minutes

/** Tallies the tracker's answers against what is known to be true. */
export class Scoreboard {
  constructor(minutes) {
    this.rows = new Map(minutes.map((after) => [after, { after, buses: 0, matched: 0, right: 0, ambiguous: 0, notFound: 0 }]));
    this.stops = { real: 0, found: 0, listed: 0, onRoute: 0, inRange: 0 };
    this.errors = [];
    this.flatErrors = [];
    this.misses = new Map();
  }

  /**
   * @param after which row to count this under
   * @param truth { route, direction, stops, calls } calls being Map of stop id to the time the bus
   *   really got there. Without stops, only the route is scored.
   */
  add(after, bus, arrivals, truth, now) {
    const row = this.rows.get(after);
    const { route, direction, stops } = truth;
    row.buses++;
    if (bus.status === 'matched') {
      row.matched++;
      if (bus.routeId === route.id && bus.direction === direction) row.right++;
      else {
        const miss = `${route.name} (direction ${direction}) taken for ${bus.route} (direction ${bus.direction})`;
        this.misses.set(miss, (this.misses.get(miss) ?? 0) + 1);
      }
    } else if (bus.status === 'ambiguous') row.ambiguous++;
    else row.notFound++;

    if (!stops) return;
    const calls = new Map([...truth.calls].filter(([, t]) => t > now && t <= now + AHEAD));
    const onRoute = new Set(stops.map((s) => s.id));
    this.stops.real += calls.size;
    for (const a of arrivals) {
      if (a.time <= now + AHEAD) {
        this.stops.listed++;
        if (onRoute.has(a.stopId)) this.stops.onRoute++;
      }
      const actual = calls.get(a.stopId);
      if (!actual) continue;
      this.stops.found++;
      this.errors.push(Math.abs(a.time - actual));
      this.flatErrors.push(Math.abs(bus.time + a.distance / 4.2 - actual));
      if (actual >= a.earliest && actual <= a.latest) this.stops.inRange++;
    }
  }

  result() {
    const { real, found, listed, onRoute, inRange } = this.stops;
    return {
      matching: [...this.rows.values()],
      arrivals: {
        upcomingCalls: real,
        predicted: ratio(found, real),
        onTheRightRoute: ratio(onRoute, listed),
        medianErrorSeconds: quantile(this.errors, 0.5),
        ninetiethPercentileErrorSeconds: quantile(this.errors, 0.9),
        fixedSpeedMedianErrorSeconds: quantile(this.flatErrors, 0.5),
        insideRange: ratio(inRange, found),
      },
      misses: [...this.misses].sort((a, b) => b[1] - a[1]),
    };
  }
}

/**
 * Scores the tracker on a recording of a real feed that already states each bus's trip.
 *
 * The tracker is shown only positions. The stated trips are kept aside as the answer key. A trip
 * that is missing from the timetable is scored on its route alone, if the feed gives a direction.
 *
 * @param snapshots [{ now, pings }] in time order, pings as decodeVehiclePositions() returns them
 */
export function scoreRecording(network, snapshots, { minutes = [3, 5, 10, 15, 20], options = {} } = {}) {
  // A run is one bus on one trip, for as long as the feed says so.
  const runs = [];
  const open = new Map();
  let unknownTrips = 0;
  for (const { pings } of snapshots) {
    for (const p of pings) {
      let run = open.get(p.id);
      if (run && p.time <= run.pings.at(-1).time) continue;
      if (!run || run.tripId !== p.tripId) {
        const pattern = network.patternOfTrip.get(p.tripId);
        const route = pattern?.route ?? network.routes.get(p.routeId);
        const direction = pattern?.direction ?? p.direction;
        run = { id: p.id, tripId: p.tripId, pattern, route, direction, stops: pattern?.stops, pings: [], due: [...minutes] };
        open.set(p.id, run);
        if (p.tripId && !pattern) unknownTrips++;
        if (route && direction !== undefined) runs.push(run);
      }
      run.pings.push(p);
    }
  }
  for (const run of runs) run.calls = run.pattern && observedCalls(network, run);

  const board = new Scoreboard(minutes);
  const end = snapshots.at(-1)?.now;
  const tracker = new Tracker(network, options);
  const current = new Map();
  const queue = [...runs].sort((a, b) => a.pings[0].time - b.pings[0].time);
  for (const { now, pings } of snapshots) {
    for (const { id, lat, lon, time } of pings) tracker.add({ id, lat, lon, time }, now);
    while (queue.length && queue[0].pings[0].time <= now) {
      const run = queue.shift();
      current.set(run.id, run);
    }
    const due = [...current.values()].filter((r) => r.due.length && now >= r.pings[0].time + r.due[0] * 60);
    if (!due.length) continue;
    const buses = new Map(tracker.buses(now).map((b) => [b.id, b]));
    for (const run of due) {
      const after = run.due.shift();
      const bus = buses.get(run.id);
      // Only while the bus is still on this trip and still being heard from.
      if (!bus || run.pings.at(-1).time < now || bus.freshness === 'stale' || run.calls === null) continue;
      // Near the end, arrivals still to come were never seen, which would flatter the short waits.
      const truth = now + AHEAD <= end ? run : { ...run, stops: undefined };
      board.add(after, bus, tracker.arrivalsForBus(run.id, now), truth, now);
    }
  }
  return { ...board.result(), runs: runs.length, unknownTrips };
}

/** When a bus passed each stop, read off its track along the line of the trip it was really on. */
function observedCalls(network, run) {
  const { pattern } = run;
  const fixes = [];
  for (const p of run.pings) {
    const [x, y] = network.proj.toXY(p.lat, p.lon);
    const places = network.locate(x, y, 100);
    if (places.has(pattern.lineIndex)) fixes.push({ x, y, time: p.time, places });
  }
  // A bus that is mostly away from its stated line is on a detour or has the wrong trip set.
  if (fixes.length < 4 || fixes.length < run.pings.length * 0.7) return null;
  const track = followLine(fixes, pattern.lineIndex, 25);
  const calls = new Map();
  let s = pattern.stops.findIndex((stop) => stop.along > track[0].along);
  for (let i = 1; i < track.length && s >= 0; i++) {
    const [a, b] = [track[i - 1], track[i]];
    for (; s < pattern.stops.length && pattern.stops[s].along <= b.along; s++) {
      const { id, along } = pattern.stops[s];
      const share = b.along > a.along ? Math.max(0, (along - a.along) / (b.along - a.along)) : 1;
      if (b.time - a.time <= 120 && !calls.has(id)) calls.set(id, a.time + share * (b.time - a.time));
    }
  }
  return calls;
}

const ratio = (a, b) => (b ? Math.round((a / b) * 1000) / 1000 : null);
const quantile = (v, q) => (v.length ? Math.round(v.sort((a, b) => a - b)[Math.floor(q * (v.length - 1))]) : null);
