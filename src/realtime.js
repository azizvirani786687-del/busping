/**
 * Just enough protobuf to read and write GTFS-Realtime VehiclePositions.
 * https://gtfs.org/documentation/realtime/proto/
 */

/** Reads a VehiclePositions feed into pings for Tracker.add(). Vehicles without a position or time are skipped. */
export function decodeVehiclePositions(bytes) {
  const pings = [];
  let feedTime;
  const root = fields(bytes);
  const header = root.find((f) => f.no === 1);
  if (header) feedTime = num(fields(header.value), 3);
  for (const e of root) {
    if (e.no !== 2) continue;
    const entity = fields(e.value);
    const v = sub(entity, 4);
    const pos = v && sub(v, 2);
    if (!pos) continue;
    const trip = sub(v, 1);
    const descriptor = sub(v, 8);
    pings.push({
      id: (descriptor && (text(descriptor, 1) || text(descriptor, 2))) || text(entity, 1),
      lat: num(pos, 1),
      lon: num(pos, 2),
      time: num(v, 5),
      tripId: (trip && text(trip, 1)) || undefined,
      routeId: (trip && text(trip, 5)) || undefined,
      direction: trip && num(trip, 6) !== undefined ? String(num(trip, 6)) : undefined,
    });
  }
  return { time: feedTime, pings: pings.filter((p) => p.time > 0) };
}

/** Writes buses from Tracker.buses() as a VehiclePositions feed, with route_id filled in where matched. */
export function encodeVehiclePositions(buses, now) {
  const header = [...str(1, '2.0'), ...int(2, 0), ...int(3, Math.floor(now))];
  const out = [...msg(1, header)];
  for (const b of buses) {
    const vehicle = [
      ...(b.status === 'matched' ? msg(1, [...str(5, b.routeId), ...(/^[01]$/.test(b.direction) ? int(6, +b.direction) : [])]) : []),
      ...msg(2, [...float(1, b.lat), ...float(2, b.lon)]),
      ...int(5, Math.floor(b.time)),
      ...msg(8, str(1, String(b.id))),
    ];
    for (const byte of msg(2, [...str(1, String(b.id)), ...msg(4, vehicle)])) out.push(byte);
  }
  return Uint8Array.from(out);
}

function fields(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = [];
  let i = 0;
  const varint = () => {
    let v = 0;
    let scale = 1;
    for (let n = 0; n < 10; n++) {
      if (i >= bytes.length) throw new Error('GTFS-Realtime feed is cut short');
      const b = bytes[i++];
      v += (b & 0x7f) * scale;
      if (b < 0x80) return v;
      scale *= 128;
    }
    throw new Error('Not a GTFS-Realtime feed');
  };
  while (i < bytes.length) {
    const tag = varint();
    const no = Math.floor(tag / 8);
    const type = tag % 8;
    let value;
    if (type === 0) value = varint();
    else {
      const size = type === 2 ? varint() : type === 5 ? 4 : type === 1 ? 8 : -1;
      if (size < 0) throw new Error('Not a GTFS-Realtime feed');
      if (i + size > bytes.length) throw new Error('GTFS-Realtime feed is cut short');
      value = type === 5 ? view.getFloat32(i, true) : type === 1 ? view.getFloat64(i, true) : bytes.subarray(i, i + size);
      i += size;
    }
    out.push({ no, value });
  }
  return out;
}
const get = (fs, no) => fs.findLast((f) => f.no === no)?.value;
const num = (fs, no) => (typeof get(fs, no) === 'number' ? get(fs, no) : undefined);
const sub = (fs, no) => (get(fs, no) instanceof Uint8Array ? fields(get(fs, no)) : undefined);
const text = (fs, no) => (get(fs, no) instanceof Uint8Array ? new TextDecoder().decode(get(fs, no)) : undefined);

function varintBytes(n) {
  const out = [];
  while (n >= 128) {
    out.push((n % 128) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}
const int = (no, v) => [...varintBytes(no * 8), ...varintBytes(v)];
const msg = (no, body) => [...varintBytes(no * 8 + 2), ...varintBytes(body.length), ...body];
const str = (no, s) => msg(no, [...new TextEncoder().encode(s)]);
const float = (no, v) => [...varintBytes(no * 8 + 5), ...new Uint8Array(new Float32Array([v]).buffer)];
