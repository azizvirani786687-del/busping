import { matchRoute, MATCH_DEFAULTS } from './matcher.js';
import { predictArrivals } from './eta.js';

export const TRACK_DEFAULTS = {
  ...MATCH_DEFAULTS,
  liveFor: 90, // a position this fresh is "live"
  staleAfter: 300, // older than this is "stale": still shown, but no arrival times
  forgetAfter: 1800,
  frozenAfter: 180, // the whole feed is "frozen" when no bus has reported for this long
  history: 1800,
  maxFixes: 60,
  maxSpeed: 40, // m/s; a faster jump is a GPS glitch
};

/**
 * Feed it GPS pings; ask it where the buses are and when they arrive.
 *
 * All times are Unix seconds. Nothing in here reads the clock: pass `now` yourself, so recorded
 * data can be replayed exactly.
 */
export class Tracker {
  constructor(network, options = {}) {
    this.network = network;
    this.options = { ...TRACK_DEFAULTS, ...options };
    this.vehicles = new Map();
    this.newest = null;
  }

  /**
   * Adds one ping. Returns false if it was ignored: a repeat, out of order, from the future,
   * or an impossible jump.
   *
   * @param ping { id, lat, lon, time, routeId? } routeId is only for feeds that already state it.
   */
  add({ id, lat, lon, time, routeId }, now = time) {
    const o = this.options;
    if (id == null || ![lat, lon, time].every(Number.isFinite)) return false;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return false;
    if (time > now + 60) return false;

    const v = this.vehicles.get(id) ?? { id, fixes: [], jumps: 0 };
    const [x, y] = this.network.proj.toXY(lat, lon);
    const last = v.fixes.at(-1);
    if (last) {
      if (time <= last.time) return false;
      if (Math.hypot(x - last.x, y - last.y) > o.maxSpeed * (time - last.time) + 200) {
        // One wild ping is a glitch. Three in a row means the old position was the wrong one.
        if (++v.jumps < 3) return false;
        v.fixes = [];
      } else if (time - last.time > o.staleAfter) {
        v.fixes = []; // after a long silence the bus may be on another trip
      }
    }
    v.jumps = 0;
    v.routeId = routeId || undefined;
    v.fixes.push({ lat, lon, x, y, time, places: this.network.locate(x, y, o.radius) });
    while (v.fixes.length > o.maxFixes || v.fixes[0].time < time - o.history) v.fixes.shift();
    v.match = null;
    this.vehicles.set(id, v);
    this.newest = Math.max(this.newest ?? time, time);
    return true;
  }

  /** Every bus seen recently, with how fresh its position is and what is known of its route. */
  buses(now) {
    const out = [];
    for (const v of this.vehicles.values()) {
      const last = v.fixes.at(-1);
      const age = Math.max(0, now - last.time);
      if (age > this.options.forgetAfter) {
        this.vehicles.delete(v.id);
        continue;
      }
      const m = this.#match(v);
      const bus = { id: v.id, lat: last.lat, lon: last.lon, time: last.time, age, freshness: this.#freshness(age), status: m.status };
      if (m.status === 'matched') Object.assign(bus, describe(m.candidates[0]));
      if (m.status === 'ambiguous') bus.candidates = m.candidates.slice(0, 5).map(describe);
      out.push(bus);
    }
    return out;
  }

  /**
   * Coming arrivals at a stop, soonest first. Stale buses are left out rather than guessed at.
   *
   * A bus whose route is still ambiguous is listed when nearly all its possible routes call here:
   * `routes` then holds every name it might turn out to be.
   */
  arrivals(stopId, now, { limit = 10 } = {}) {
    if (!this.network.patternsByStop.has(stopId)) return [];
    const out = [];
    for (const v of this.vehicles.values()) {
      const a = this.#predict(v, now).get(stopId);
      if (!a || a.latest < now) continue;
      const age = Math.max(0, now - v.fixes.at(-1).time);
      out.push({ busId: v.id, ...a, time: Math.max(a.time, Math.round(now)), age, freshness: this.#freshness(age) });
    }
    return out.sort((a, b) => a.time - b.time).slice(0, limit);
  }

  /** Arrivals at every stop one bus is expected to reach. Empty if too little is known. */
  arrivalsForBus(id, now) {
    const v = this.vehicles.get(id);
    return v ? [...this.#predict(v, now).values()] : [];
  }

  /** Health of the feed as a whole. A frozen feed looks fine bus by bus, so check this first. */
  health(now) {
    const counts = { live: 0, delayed: 0, stale: 0, matched: 0, ambiguous: 0, off_route: 0, waiting: 0 };
    for (const b of this.buses(now)) {
      counts[b.freshness]++;
      counts[b.status]++;
    }
    const age = this.newest === null ? null : Math.max(0, now - this.newest);
    return { frozen: age === null || age > this.options.frozenAfter, newestAge: age, ...counts };
  }

  #freshness(age) {
    return age <= this.options.liveFor ? 'live' : age <= this.options.staleAfter ? 'delayed' : 'stale';
  }

  #match(v) {
    if (!v.match) {
      v.match = matchRoute(this.network, v.fixes, { ...this.options, routeId: v.routeId });
      v.arrivals = null;
    }
    return v.match;
  }

  /** Map of stop id to arrival, for stops that enough of the probability agrees on. */
  #predict(v, now) {
    if (now - v.fixes.at(-1).time > this.options.staleAfter) return new Map();
    const m = this.#match(v);
    if (v.arrivals) return v.arrivals;
    v.arrivals = new Map();
    if (!m.candidates) return v.arrivals;
    const fixes = v.fixes.slice(-m.used);
    const byStop = new Map();
    for (const c of m.candidates) {
      const track = fixes.map((f, i) => ({ time: f.time, along: c.path[i] })).filter((p) => p.along !== null);
      const here = new Set();
      for (const a of predictArrivals(c.pattern, track)) {
        if (here.has(a.stopId)) continue; // a loop calls twice; the first call is the useful one
        here.add(a.stopId);
        const seen = byStop.get(a.stopId);
        if (seen) {
          seen.confidence += c.confidence;
          if (!seen.routes.includes(c.pattern.route.name)) seen.routes.push(c.pattern.route.name);
        } else byStop.set(a.stopId, { routes: [c.pattern.route.name], headsign: c.pattern.headsign, ...a, confidence: c.confidence });
      }
    }
    for (const [stop, a] of byStop) {
      if (a.confidence < this.options.minConfidence) continue;
      a.confidence = round(a.confidence);
      v.arrivals.set(stop, a);
    }
    return v.arrivals;
  }
}

const round = (c) => Math.round(Math.min(1, c) * 1000) / 1000;

const describe = ({ pattern, confidence }) => ({
  routeId: pattern.route.id,
  route: pattern.route.name,
  direction: pattern.direction,
  headsign: pattern.headsign,
  confidence: round(confidence),
});
