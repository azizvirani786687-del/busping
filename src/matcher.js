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
const NONE_COST = 3.2; // average cost per fix at which "on no known route" becomes the better story

/**
 * Works out which pattern a series of fixes follows.
 *
 * Each candidate line is scored with a small hidden Markov model: a fix should be close to the
 * line, and progress along the line should agree with how far the bus really moved. Moving the
 * wrong way is heavily penalised, which is what separates the two directions of one road.
 *
 * @param fixes oldest first, each { x, y, places } with places from Network.locate()
 * @returns { status: 'matched' | 'ambiguous' | 'off_route' | 'waiting', candidates?, used? } with
 *   candidates likeliest first; confidences are shares of 1
 */
export function matchRoute(network, fixes, options = {}) {
  const o = { ...MATCH_DEFAULTS, ...options };
  // Try the whole history first. A bus that has just turned round at a terminus fits nothing over
  // its whole history, so fall back to the recent part of it.
  let result = { status: 'waiting' };
  for (const share of [1, 0.5, 0.25]) {
    const part = share === 1 ? fixes : fixes.slice(-Math.max(o.minFixes, Math.ceil(fixes.length * share)));
    const r = matchWindow(network, part, o);
    if (r.status === 'matched' || r.status === 'ambiguous') return r;
    if (share === 1) result = r;
    if (r.status === 'waiting') break;
  }
  return result;
}

function matchWindow(network, fixes, o) {
  if (fixes.length < o.minFixes || spread(fixes) < o.minTravel) return { status: 'waiting' };

  const hits = new Map();
  for (const f of fixes) for (const li of f.places.keys()) hits.set(li, (hits.get(li) ?? 0) + 1);

  const scored = [];
  for (const [li, n] of hits) {
    if (n < fixes.length * 0.7) continue;
    const patterns = o.routeId
      ? network.uniqueLines[li].patterns.filter((p) => p.route.id === o.routeId)
      : network.uniqueLines[li].patterns;
    if (!patterns.length) continue;
    const sigma = patterns[0].hasShape ? o.gpsError : o.straightLineError;
    const { cost, path } = follow(fixes, li, sigma);
    for (const pattern of patterns) scored.push({ pattern, cost, along: path.at(-1), path });
  }

  // Neighbouring fixes share the same GPS error, so they count for less than independent evidence.
  const temper = 0.5;
  const base = NONE_COST * fixes.length;
  const none = 1; // weight of "on no known route", the yardstick for the rest
  let total = none;
  const groups = new Map();
  for (const s of scored) {
    // Busier patterns are likelier, but only gently: the timetable says little about today.
    const w = Math.exp(Math.min(500, temper * (base - s.cost))) * Math.sqrt(s.pattern.trips);
    total += w;
    const k = `${s.pattern.route.id}\u0000${s.pattern.direction}`;
    const g = groups.get(k) ?? { weight: 0, best: null, bestWeight: -1 };
    g.weight += w;
    if (w > g.bestWeight) Object.assign(g, { best: s, bestWeight: w });
    groups.set(k, g);
  }
  const ranked = [...groups.values()].sort((a, b) => b.weight - a.weight);
  if (!ranked.length || none / total > 0.5) return { status: 'off_route' };

  const candidates = ranked
    .map((g) => ({ pattern: g.best.pattern, along: g.best.along, path: g.best.path, confidence: g.weight / total }))
    .filter((c, i) => i === 0 || c.confidence >= 0.005);
  const status = candidates[0].confidence >= o.minConfidence ? 'matched' : 'ambiguous';
  return { status, candidates, used: fixes.length };
}

/** Cheapest way to walk the fixes along one line (Viterbi). */
function follow(fixes, li, sigma) {
  let states = null;
  let offCost = 0;
  let last = null;
  const steps = [];
  for (const f of fixes) {
    const places = f.places.get(li);
    if (!places) {
      offCost += OFF_COST;
      steps.push(null);
      continue;
    }
    const next = places.map(({ along, d }) => {
      const emission = (d * d) / (2 * sigma * sigma);
      if (!states) return { along, cost: emission, from: null };
      const moved = Math.hypot(f.x - last.x, f.y - last.y);
      let best = null;
      for (const s of states) {
        const progress = along - s.along;
        // A line is never shorter than the straight hop, but may be longer round a bend.
        const mismatch = progress < moved ? moved - progress : Math.max(0, progress - moved * 1.4);
        const cost = s.cost + Math.min(12, (mismatch / (SLACK + 0.1 * moved)) ** 2 / 2);
        if (!best || cost < best.cost) best = { along, cost, from: s };
      }
      best.cost += emission;
      return best;
    });
    states = next;
    last = f;
    steps.push(true);
  }
  let node = states.reduce((a, b) => (b.cost < a.cost ? b : a));
  const cost = node.cost + offCost;
  const path = new Array(fixes.length).fill(null);
  for (let i = fixes.length - 1; i >= 0; i--) {
    if (!steps[i]) continue;
    path[i] = node.along;
    node = node.from;
  }
  // If the newest fix was off the line, carry the last known place forward.
  if (path.at(-1) === null) path[path.length - 1] = path.findLast((a) => a !== null);
  return { cost, path };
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
