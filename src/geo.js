const M_PER_DEG = 111320;

/** A flat x/y projection in metres. Accurate to well under 1% across one city or state. */
export function projection(lat0) {
  const kx = M_PER_DEG * Math.cos((lat0 * Math.PI) / 180);
  return {
    toXY: (lat, lon) => [lon * kx, lat * M_PER_DEG],
    toLatLon: (x, y) => [y / M_PER_DEG, x / kx],
  };
}

export const dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);

/** Nearest point on segment AB to P: distance `d`, and `t` from 0 (at A) to 1 (at B). */
export function nearestOnSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return { d: Math.hypot(px - ax - t * dx, py - ay - t * dy), t };
}
