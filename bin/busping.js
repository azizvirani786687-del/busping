#!/usr/bin/env node
import { createServer } from 'node:http';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Network, Tracker, decodeVehiclePositions, encodeVehiclePositions, scoreRecording } from '../src/index.js';
import { loadNetwork } from '../src/node.js';
import { evaluate, sampleCity } from '../src/simulate.js';

const ROOT = join(fileURLToPath(import.meta.url), '../..');
const HELP = `busping: plain bus GPS in, routes and arrival times out

  busping demo                                       a made-up city in your browser
  busping serve --gtfs <zip|folder|url> --positions <url|file>
                                                     your own timetable and GPS feed
  busping record --positions <url> --out <folder>     save a live feed for a while (--minutes, default 60)
  busping score --gtfs <zip|folder|url> --recording <folder>
                                                     hide the routes in a recording, then see how many
                                                     busping gets right
  busping evaluate [--gtfs <zip|folder|url>]         score the matching on simulated buses

Options
  --port <n>       default 8080
  --host <name>    default localhost
  --every <s>      seconds between position requests, default 20
  --buses <n>      buses to simulate in evaluate, default 200
  --interval <s>   seconds between simulated pings in evaluate, default 20
  --seed <n>       random seed for evaluate, default 1

--positions takes a GTFS-Realtime VehiclePositions feed, or JSON:
  [{ "id": "TS09-1234", "lat": 17.4, "lon": 78.4, "time": 1767000000 }]
`;

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    gtfs: { type: 'string' },
    positions: { type: 'string' },
    port: { type: 'string', default: '8080' },
    host: { type: 'string', default: 'localhost' },
    every: { type: 'string', default: '20' },
    buses: { type: 'string', default: '200' },
    interval: { type: 'string', default: '20' },
    seed: { type: 'string', default: '1' },
    out: { type: 'string' },
    minutes: { type: 'string', default: '60' },
    recording: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
});

const now = () => Date.now() / 1000;

try {
  const command = positionals[0];
  if (opt.help || !command) console.log(HELP);
  else if (command === 'demo') listen(async () => null);
  else if (command === 'serve') await serve();
  else if (command === 'evaluate') await runEvaluation();
  else if (command === 'record') await record();
  else if (command === 'score') await score();
  else throw new Error(`Unknown command "${command}". Try: busping --help`);
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}

async function serve() {
  if (!opt.gtfs || !opt.positions) throw new Error('serve needs --gtfs and --positions. Try: busping --help');
  const every = Number(opt.every);
  if (!(every >= 1)) throw new Error('--every must be at least 1 second');
  console.log('Loading the timetable...');
  const network = await loadNetwork(opt.gtfs);
  console.log(`${network.routes.size} routes, ${network.stops.size} stops`);
  const tracker = new Tracker(network);
  let feedError = null;

  const poll = async () => {
    try {
      const pings = parsePositions(await readBytes(opt.positions));
      const t = now();
      for (const p of pings) tracker.add(p, t);
      feedError = null;
    } catch (e) {
      if (feedError !== e.message) console.error(`Position feed: ${e.message}`);
      feedError = e.message;
    }
    setTimeout(poll, every * 1000);
  };
  await poll();

  // Lines without a shape are only straight hops between stops, so leave them off a map that has better.
  const shaped = network.uniqueLines.filter((l) => l.patterns[0].hasShape);
  const map = JSON.stringify({
    stops: [...network.stops.values()].map(({ id, name, lat, lon }) => ({ id, name, lat, lon })),
    lines: (shaped.length ? shaped : network.uniqueLines).map(({ line }) =>
      line.xs.map((x, i) => network.proj.toLatLon(x, line.ys[i]).map((v) => Math.round(v * 1e5) / 1e5)),
    ),
  });
  const json = (body) => ({ type: 'application/json', body: typeof body === 'string' ? body : JSON.stringify(body) });
  listen(async (url) => {
    const t = now();
    if (url.pathname === '/api/network') return json(map);
    if (url.pathname === '/api/buses') return json({ now: t, feedError, health: tracker.health(t), buses: tracker.buses(t) });
    if (url.pathname === '/api/arrivals') return json({ now: t, arrivals: tracker.arrivals(url.searchParams.get('stop'), t) });
    if (url.pathname === '/vehicle_positions.pb') {
      return { type: 'application/x-protobuf', body: Buffer.from(encodeVehiclePositions(tracker.buses(t), t)) };
    }
    return null;
  });
}

async function readBytes(source) {
  if (/^https?:/.test(source)) {
    const res = await fetch(source, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
  return new Uint8Array(await readFile(source));
}

function parsePositions(bytes) {
  const first = String.fromCharCode(bytes.find((b) => b > 32) ?? 0);
  if (first !== '[') return decodeVehiclePositions(bytes).pings;
  return JSON.parse(new TextDecoder().decode(bytes));
}

function listen(api) {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/') return res.writeHead(302, { location: '/demo/' }).end();
      const answer = await api(url);
      if (answer) return res.writeHead(200, { 'content-type': answer.type }).end(answer.body);
      const path = normalize(decodeURIComponent(url.pathname)).replace(/[\\/]$/, `${sep}index.html`);
      const allowed = [`${sep}demo${sep}`, `${sep}src${sep}`].some((dir) => path.startsWith(dir));
      const file = allowed && (await readFile(join(ROOT, path)).catch(() => null));
      if (!file) return res.writeHead(404).end('Not found');
      res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(file);
    } catch {
      res.writeHead(400).end('Bad request');
    }
  });
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${opt.port} is busy. Try --port 8081` : e.message);
    process.exit(1);
  });
  server.listen(Number(opt.port), opt.host, () => console.log(`Open http://${opt.host}:${opt.port}/demo/`));
}

async function record() {
  if (!opt.positions || !opt.out) throw new Error('record needs --positions and --out. Try: busping --help');
  const every = Number(opt.every);
  if (!(every >= 5)) throw new Error('--every must be at least 5 seconds');
  await mkdir(opt.out, { recursive: true });
  const end = now() + Number(opt.minutes) * 60;
  console.log(`Recording for ${opt.minutes} minutes. Press Ctrl+C to stop early; what is saved so far still counts.`);
  let saved = 0;
  while (now() < end) {
    try {
      const bytes = await readBytes(opt.positions);
      const buses = parsePositions(bytes).length;
      await writeFile(join(opt.out, `${Math.floor(now())}.bin`), bytes);
      if (saved++ === 0) console.log(`The feed works: ${buses} buses`);
    } catch (e) {
      console.error(`Skipped one: ${e.message}`);
    }
    await new Promise((resolve) => setTimeout(resolve, every * 1000));
  }
  console.log(`Saved ${saved} snapshots in ${opt.out}`);
}

async function score() {
  if (!opt.gtfs || !opt.recording) throw new Error('score needs --gtfs and --recording. Try: busping --help');
  const files = (await readdir(opt.recording)).filter((f) => /^\d+\.(bin|pb|json)$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b));
  if (!files.length) throw new Error(`No recording found in ${opt.recording}`);
  const network = await loadNetwork(opt.gtfs);
  const snapshots = [];
  for (const f of files) {
    try {
      snapshots.push({ now: parseInt(f), pings: parsePositions(await readBytes(join(opt.recording, f))) });
    } catch (e) {
      console.error(`Skipped ${f}: ${e.message}`);
    }
  }
  const result = scoreRecording(network, snapshots);
  if (!result.runs) throw new Error('The feed does not say which route its buses are on, so there is nothing to score against.');
  if (result.unknownTrips) {
    console.log(`${result.unknownTrips} trips in the feed are not in this timetable. Is it the current one? They are scored on route only.\n`);
  }
  printResult(result);
  if (result.misses.length) {
    console.log('Most common mistakes');
    for (const [what, times] of result.misses.slice(0, 10)) console.log(`  ${times} x ${what}`);
  }
}

async function runEvaluation() {
  const network = opt.gtfs ? await loadNetwork(opt.gtfs) : new Network(sampleCity());
  const result = evaluate(network, { buses: Number(opt.buses), seed: Number(opt.seed), interval: Number(opt.interval) });
  printResult(result);
}

function printResult(result) {
  console.log('Route matching, by minutes of GPS seen');
  console.table(result.matching);
  console.log('Arrivals in the next 15 minutes');
  console.table(result.arrivals);
}
