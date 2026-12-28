import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { parseCsv } from './csv.js';
import { Network } from './network.js';

const REQUIRED = ['routes', 'trips', 'stops', 'stop_times'];

/** Loads GTFS from a .zip, a folder of .txt files, or a URL of a .zip. */
export async function loadNetwork(source) {
  let read;
  if (/^https?:/.test(source)) {
    const res = await fetch(source);
    if (!res.ok) throw new Error(`Could not download the GTFS: HTTP ${res.status}`);
    read = zipReader(Buffer.from(await res.arrayBuffer()));
  } else if ((await stat(source)).isDirectory()) {
    read = (name) => readFile(join(source, name), 'utf8').catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
  } else read = zipReader(await readFile(source));

  const tables = {};
  for (const t of [...REQUIRED, 'shapes']) {
    const text = await read(`${t}.txt`);
    if (text == null && REQUIRED.includes(t)) throw new Error(`GTFS is missing ${t}.txt`);
    tables[t] = text == null ? [] : parseCsv(text);
  }
  return new Network(tables);
}

/** Minimal zip reader: stored and deflated entries, no zip64. */
function zipReader(buf) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('Not a zip file');
  const entries = new Map();
  let p = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    const nameLength = buf.readUInt16LE(p + 28);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLength);
    entries.set(name.split('/').pop(), { method: buf.readUInt16LE(p + 10), size: buf.readUInt32LE(p + 20), at: buf.readUInt32LE(p + 42) });
    p += 46 + nameLength + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return (name) => {
    const e = entries.get(name);
    if (!e) return null;
    const start = e.at + 30 + buf.readUInt16LE(e.at + 26) + buf.readUInt16LE(e.at + 28);
    const data = buf.subarray(start, start + e.size);
    if (e.method === 0) return data.toString('utf8');
    if (e.method === 8) return inflateRawSync(data).toString('utf8');
    throw new Error(`${name} uses an unsupported zip compression method`);
  };
}
