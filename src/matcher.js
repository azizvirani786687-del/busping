/** Settings for matching. Distances in metres, times in seconds. */
export const MATCH_DEFAULTS = {
  radius: 80, // a fix further than this from a line is off that line
  gpsError: 18, // typical GPS error
  straightLineError: 60, // used where the GTFS has no shape, only stops joined by straight lines
  minTravel: 400, // a bus must have moved this far before a route is guessed
  minFixes: 4,
  minConfidence: 0.85, // below this the answer is "ambiguous", not a guess
};

const SLACK = 40; // how far progress along the line may disagree with GPS movement, per ping
const OFF_COST = 8; // cost of a fix that is not on the line at all
const NONE_COST = 3.2; // cost per fix at which "on no known route" becomes the better story
const SWITCH_COST = 14; // cost of having started a new trip at any one fix
const FINISHED = 150; // this close to the end of its line, a bus has finished its trip
const TEMPER = 0.5; // neighbouring fixes share the same GPS error, so each counts for less

/**
 * Works out which pattern a series of fixes follows now.
 *
 * This is a hidden Markov model over every nearby line at once: a fix should be close to the line,
 * and progress along the line should agree with how far the bus really moved. Moving the wrong way
 * is heavily penalised, which separates the two directions of one road.
 *
 * A bus may start a new trip at any fix. Whatever explained the fixes before that then counts
 * equally for every line, so a long outward trip does not drown out the first minutes of the return.
 *
 * @param fixes oldest first, each { x, y, places } with places from Network.locate()
 * @returns { status: 'matched' | 'ambiguous' | 'off_route' | 'waiting', candidates? } with
 *   candidates likeliest first; confidences are shares of 1
 */
export function matchRoute(network, fixes, options = {}) {
  const o = { ...MATCH_DEFAULTS, ...options };
  if (fixes.length < o.minFixes || spread(fixes) < o.minTravel) return { status: 'waiting' };

  let lines = new Map(); // line index to its possible states
  let none = 0; // cost of "on no known route"
  let best = 0; // cost of the best story so far, whatever it is
  fixes.forEach((fix, i) => {
    const start = i === 0 ? 0 : best + SWITCH_COST;
    none = Math.min(none, start) + NONE_COST;
    const next = new Map();
    for (const [li, places] of fix.places) {
      const { patterns } = network.uniqueLines[li];
      if (o.routeId && !patterns.some((p) => p.route.id === o.routeId)) continue;
      const sigma = patterns[0].hasShape ? o.gpsError : o.straightLineError;
      next.set(li, places.map((place) => step(lines.get(li), place, fix, i, sigma, start)));
    }
    for (const [li, states] of lines) {
      if (next.has(li)) continue;
      const kept = states.map((s) => ({ ...s, cost: s.cost + OFF_COST })).filter((s) => s.cost < none + 40);
      if (kept.length) next.set(li, kept);
    }
    lines = next;
    best = none;
    for (const states of lines.values()) for (const s of states) if (s.cost < best) best = s.cost;
  });

  const weigh = (cost) => Math.exp(TEMPER * (best - cost));
  const noneWeight = weigh(none);
  let total = noneWeight;
  const groups = new Map();
  for (const [li, states] of lines) {
    const state = states.reduce((a, b) => (b.cost < a.cost ? b : a));
    for (const pattern of network.uniqueLines[li].patterns) {
      if (o.routeId && pattern.route.id !== o.routeId) continue;
      // Busier patterns are likelier, but only gently: the timetable says little about today.
      const weight = weigh(state.cost) * Math.sqrt(pattern.trips);
      total += weight;
      const k = `${pattern.route.id}\u0000${pattern.direction}`;
      const g = groups.get(k) ?? { weight: 0, top: -1 };
      g.weight += weight;
      if (weight > g.top) Object.assign(g, { top: weight, pattern, state });
      groups.set(k, g);
    }
  }
  const ranked = [...groups.values()].sort((a, b) => b.weight - a.weight);
  if (!ranked.length || noneWeight / total > 0.5) return { status: 'off_route' };
  // At the end of the line the old trip is over, and nothing yet shows what the next one is.
  if (ranked[0].pattern.line.length - ranked[0].state.along < FINISHED) return { status: 'waiting' };

  const candidates = ranked
    .map((g) => ({ pattern: g.pattern, confidence: g.weight / total, track: trackOf(g.state, fixes) }))
    .filter((c, i) => i === 0 || c.confidence >= 0.005);
  return { status: candidates[0].confidence >= o.minConfidence ? 'matched' : 'ambiguous', candidates };
}

/** The cheapest way to be at this place on a line: carry on from an earlier state, or start here. */
function step(states, { along, d }, fix, i, sigma, start) {
  let cost = start;
  let from = null;
  for (const s of states ?? []) {
    const c = s.cost + moveCost(along - s.along, Math.hypot(fix.x - s.x, fix.y - s.y));
    if (c < cost) {
      cost = c;
      from = s;
    }
  }
  return { along, x: fix.x, y: fix.y, i, from, cost: cost + (d * d) / (2 * sigma * sigma) };
}

/** How badly progress along a line disagrees with the distance the bus really moved. */
function moveCost(progress, moved) {
  // A line is never shorter than the straight hop, but may be longer round a bend.
  const mismatch = progress < moved ? moved - progress : Math.max(0, progress - moved * 1.4);
  return Math.min(12, (mismatch / (SLACK + 0.1 * moved)) ** 2 / 2);
}

/** Progress on the current trip, [{ time, along }] oldest first. */
function trackOf(state, fixes) {
  const track = [];
  for (let s = state; s; s = s.from) track.unshift({ time: fixes[s.i].time, along: s.along });
  return track;
}

/** Cheapest way to walk the fixes along one known line. All of them must be near it. */
export function followLine(fixes, li, sigma) {
  let states;
  fixes.forEach((fix, i) => {
    states = fix.places.get(li).map((place) => step(states, place, fix, i, sigma, i ? Infinity : 0));
  });
  return trackOf(states.reduce((a, b) => (b.cost < a.cost ? b : a)), fixes);
}

function spread(fixes) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const { x, y } of fixes) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return Math.hypot(maxX - minX, maxY - minY);
}
