const DEFAULT_SPEED = 4.2; // m/s, about 15 km/h including stops
const MIN_SPEED = 0.8;
const MAX_SPEED = 25;

/** Timetabled seconds needed to get from one distance along the pattern to another. */
export function plannedSeconds(pattern, from, to) {
  let total = 0;
  let covered = from;
  const timed = pattern.stops.filter((s) => s.time !== null);
  for (let i = 1; i < timed.length && covered < to; i++) {
    const a = timed[i - 1];
    const b = timed[i];
    if (b.along <= covered || b.along <= a.along) continue;
    const start = Math.max(covered, a.along);
    const end = Math.min(to, b.along);
    if (end <= start) continue;
    total += (start - covered) / DEFAULT_SPEED;
    // Timetables rounded to the minute can imply absurd speeds between close stops.
    const speed = clamp((b.along - a.along) / Math.max(1, b.time - a.time), MIN_SPEED, MAX_SPEED);
    total += (end - start) / speed;
    covered = end;
  }
  return total + Math.max(0, to - covered) / DEFAULT_SPEED;
}

/**
 * Arrival times at the stops still ahead of a matched bus.
 *
 * Starts from the timetable's running times and scales them by how this bus has actually been
 * doing. That scaling fades out further ahead, since a jam here says little about a road 10 km on.
 *
 * @param track [{ time, along }] recent matched progress, oldest first
 */
export function predictArrivals(pattern, track, { limit = Infinity } = {}) {
  const now = track.at(-1);
  const pace = observedPace(pattern, track);
  const out = [];
  for (let i = 0; i < pattern.stops.length && out.length < limit; i++) {
    const stop = pattern.stops[i];
    if (stop.along <= now.along + 15) continue;
    const planned = plannedSeconds(pattern, now.along, stop.along);
    // Average of a correction that decays with e^(-t / 15 min).
    const fade = planned > 0 ? (900 / planned) * (1 - Math.exp(-planned / 900)) : 1;
    const seconds = planned * (1 + (pace - 1) * fade);
    const margin = 30 + 0.25 * seconds;
    out.push({
      stopId: stop.id,
      stopIndex: i,
      time: Math.round(now.time + seconds),
      earliest: Math.round(now.time + Math.max(0, seconds - margin)),
      latest: Math.round(now.time + seconds + margin),
      distance: Math.round(stop.along - now.along),
    });
  }
  return out;
}

/** Actual over timetabled running time lately: 1 is on pace, 2 is twice as slow. */
function observedPace(pattern, track) {
  const now = track.at(-1);
  const start = track.find((p) => now.time - p.time <= 900) ?? now;
  const actual = now.time - start.time;
  const planned = plannedSeconds(pattern, start.along, now.along);
  const trust = 300; // seconds of "assume on pace" mixed in, so one red light does not double the ETA
  return clamp((actual + trust) / (planned + trust), 0.6, 2.5);
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
