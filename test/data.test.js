import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { Network, decodeVehiclePositions, encodeVehiclePositions, parseCsv, scoreRecording } from '../src/index.js';
import { parseTime } from '../src/network.js';
import { loadNetwork } from '../src/node.js';
import { evaluate, random, sampleCity, simulateBus } from '../src/simulate.js';

test('CSV: quotes, commas, CRLF, BOM, blank lines and missing cells', () => {
  assert.deepEqual(parseCsv('\ufeffid,name,note\r\n1,"Main, ""Old"" Gate",x\r\n\r\n2,Fort,\r\n3,Mill'), [
    { id: '1', name: 'Main, "Old" Gate', note: 'x' },
    { id: '2', name: 'Fort', note: '' },
    { id: '3', name: 'Mill', note: '' },
  ]);
  assert.deepEqual(parseCsv('a,b\n1,'), [{ a: '1', b: '' }]);
});

test('GTFS times past midnight', () => {
  assert.equal(parseTime('25:10:05'), 90605);
  assert.equal(parseTime(' 8:00:00'), 28800);
  assert.equal(parseTime(''), null);
});

test('a line that goes out and back places its stops in order', () => {
  const at = (id, lon, lat = 17) => ({ stop_id: id, stop_name: id, stop_lat: lat, stop_lon: lon });
  const trip = { trip_id: 't', route_id: 'r', shape_id: 's' };
  const shape = [78, 78.02, 78].map((lon, i) => ({ shape_id: 's', shape_pt_sequence: i, shape_pt_lat: 17, shape_pt_lon: lon }));
  const net = new Network({
    routes: [{ route_id: 'r', route_short_name: '1' }],
    trips: [trip],
    stops: [at('out', 78.005), at('far', 78.02), at('back', 78.005, 17.0001)],
    stop_times: ['out', 'far', 'back'].map((stop_id, i) => ({ trip_id: 't', stop_sequence: i, stop_id })),
    shapes: shape,
  });
  const [out, far, back] = net.patterns[0].stops.map((s) => s.along / net.patterns[0].line.length);
  assert.ok(Math.abs(out - 0.125) < 0.01 && Math.abs(far - 0.5) < 0.01 && Math.abs(back - 0.875) < 0.01, `${out} ${far} ${back}`);
});

test('loads GTFS from a folder and from a zip', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'busping-'));
  t.after(() => rm(dir, { recursive: true }));
  const files = Object.entries(sampleCity()).map(([name, rows]) => {
    const head = Object.keys(rows[0]);
    return [`${name}.txt`, [head.join(','), ...rows.map((r) => head.map((h) => r[h]).join(','))].join('\n')];
  });
  for (const [name, text] of files) await writeFile(join(dir, name), text);
  await writeFile(join(dir, 'gtfs.zip'), zip(files));
  for (const source of [dir, join(dir, 'gtfs.zip')]) {
    const net = await loadNetwork(source);
    assert.equal(net.routes.size, 7);
    assert.equal(net.patterns.length, 14);
    assert.ok(net.patterns.every((p) => p.hasShape));
  }
  await rm(join(dir, 'trips.txt'));
  await assert.rejects(loadNetwork(dir), /missing trips\.txt/);
});

function zip(files) {
  const parts = [];
  const directory = [];
  let at = 0;
  for (const [name, text] of files) {
    const data = deflateRawSync(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    parts.push(local, Buffer.from(name), data);
    directory.push(entry, Buffer.from(name));
    at += 30 + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...directory, end]);
}

test('GTFS-Realtime: what is written can be read back', () => {
  const buses = [
    { id: 'TS09 1234', lat: 17.4, lon: 78.5, time: 1_767_000_000, status: 'matched', routeId: '10H', direction: '1' },
    { id: 'హైద', lat: -1.5, lon: -78.5, time: 1_767_000_010, status: 'ambiguous' },
  ];
  const { time, pings } = decodeVehiclePositions(encodeVehiclePositions(buses, 1_767_000_020));
  assert.equal(time, 1_767_000_020);
  assert.deepEqual(pings.map((p) => [p.id, p.time, p.routeId]), [['TS09 1234', 1_767_000_000, '10H'], ['హైద', 1_767_000_010, undefined]]);
  assert.ok(Math.abs(pings[0].lat - 17.4) < 1e-5 && Math.abs(pings[1].lon + 78.5) < 1e-5);
});

test('GTFS-Realtime: a feed that is cut short or is not a feed gives a clear error', () => {
  const bytes = encodeVehiclePositions([{ id: 'a', lat: 1, lon: 1, time: 5, status: 'waiting' }], 10);
  assert.throws(() => decodeVehiclePositions(bytes.subarray(0, bytes.length - 3)), /cut short/);
  assert.throws(() => decodeVehiclePositions(new TextEncoder().encode('<html>Not found')), /feed/);
});

test('accuracy does not slip on the simulated city', () => {
  const { matching, arrivals } = evaluate(new Network(sampleCity()), { buses: 150, seed: 7 });
  const matched = matching.reduce((s, r) => s + r.matched, 0);
  const right = matching.reduce((s, r) => s + r.right, 0);
  assert.ok(right / matched > 0.97, `${right} right of ${matched}`);
  assert.ok(matching.at(-1).matched / matching.at(-1).buses > 0.85);
  assert.ok(arrivals.medianErrorSeconds < arrivals.fixedSpeedMedianErrorSeconds);
});

test('scores a recording without showing the tracker the stated routes', () => {
  const net = new Network(sampleCity());
  const rand = random(3);
  const truth = [];
  for (let i = 0; i < 40; i++) {
    const { pings, truth: t } = simulateBus(net, rand, { id: `b${i}`, start: 1_700_000_000, duration: 3000 });
    const tripId = [...net.patternOfTrip].find(([, p]) => p === t.pattern)[0];
    truth.push(...pings.map((p) => ({ ...p, tripId, routeId: t.pattern.route.id })));
  }
  const at = (route) => {
    const snapshots = [];
    for (let now = 1_700_000_020; now < 1_700_003_000; now += 20) {
      const latest = new Map();
      for (const p of truth) if (p.time <= now && p.time > now - 200) latest.set(p.id, route ? { ...p, routeId: route } : p);
      snapshots.push({ now, pings: [...latest.values()] });
    }
    return scoreRecording(net, snapshots);
  };
  const result = at();
  const row = result.matching.find((r) => r.after === 10);
  assert.ok(row.buses > 30 && row.right / row.matched > 0.95 && row.matched / row.buses > 0.7);
  assert.ok(result.arrivals.medianErrorSeconds < 120 && result.arrivals.onTheRightRoute > 0.95);
  assert.deepEqual(at('R31'), result, 'a wrong stated route changes nothing');
});
