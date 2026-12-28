# busping

**Turn plain bus GPS into "which route is this, and when does it reach my stop?"**

Many cities can tell you where their buses are, but not which route each one is running. A dot on a
map does not help much at a bus stop. busping takes those dots and the city's published timetable
([GTFS](https://gtfs.org)), works out the route of each bus from the way it moves, and estimates
when it will arrive.

**[Open the live demo](https://azizvirani786687-del.github.io/busping/demo/)** (a made-up city with simulated buses)

![The demo map: buses labelled with their route, and arrival times at a chosen stop](demo/screenshot.png)

- **It admits doubt.** Where several routes share a road, busping says "8 or 1 or 2" instead of
  picking one, and still gives arrival times for the stops they all serve.
- **It notices old data.** Every position is marked live, delayed or stale. Stale buses get no
  arrival times, and there is a separate check for the whole feed freezing.
- **It fits in with other tools.** It reads GTFS and GTFS-Realtime, and writes a GTFS-Realtime feed
  with the routes filled in.
- **It is small.** Plain JavaScript with no dependencies. The core also runs in a browser.

**Tested on real buses:** in two live feeds near Seattle, busping named the exact route of 70% of buses
after 15 minutes, and 98.6% of those were right. Arrival times were typically 65 to 81 seconds off. See
[the full results, including the mistakes](docs/results.md).

## Try it

You need [Node.js](https://nodejs.org) 20 or newer.

```sh
npx github:azizvirani786687-del/busping demo
```

Open http://localhost:8080/demo/ to see a made-up city with simulated buses.

## Use your own city

The [five-minute guide](docs/try-your-city.md) goes through this step by step. In short:

```sh
npx github:azizvirani786687-del/busping serve --gtfs city.zip --positions https://example.org/vehicle_positions.pb
```

`--gtfs` is a zip, a folder or a URL. The [Mobility Database](https://mobilitydatabase.org) lists
feeds from around the world. `--positions` is a URL or a file, either a GTFS-Realtime
VehiclePositions feed or JSON like this, with times in Unix seconds:

```json
[{ "id": "bus-42", "lat": 17.4401, "lon": 78.4982, "time": 1767000000 }]
```

| Address | What it gives |
| --- | --- |
| `/demo/` | The live map |
| `/api/buses` | Every bus, with its route or possible routes, and the health of the feed |
| `/api/arrivals?stop=STOP_ID` | The next buses at a stop |
| `/vehicle_positions.pb` | A GTFS-Realtime feed with `route_id` filled in where it is known |

**Check that you may use the feed.** Being able to open a feed's address is not permission to use
or republish it. Ask the operator if its terms are unclear. busping comes with no real bus data.

## Use it as a library

```sh
npm install github:azizvirani786687-del/busping
```

```js
import { Tracker } from 'busping';
import { loadNetwork } from 'busping/node';

const tracker = new Tracker(await loadNetwork('city.zip'));

tracker.add({ id: 'bus-42', lat: 17.4401, lon: 78.4982, time: 1767000000 });
// ...keep adding pings as they come in

const now = Date.now() / 1000;
tracker.buses(now); // where each bus is, and its route if known
tracker.arrivals('STOP_ID', now); // next buses at a stop
tracker.health(now); // is the feed alive?
```

A bus has one of four statuses:

| Status | Meaning |
| --- | --- |
| `matched` | One route and direction is at least 85% likely |
| `ambiguous` | It could be one of several; see `candidates` |
| `off_route` | It is not following any route in the timetable |
| `waiting` | It has not moved far enough to tell, or has just finished a trip |

The limits can be changed: `new Tracker(network, { minConfidence: 0.95 })`. The full list is in
[tracker.js](src/tracker.js) and [matcher.js](src/matcher.js).

## How well does it work?

[Real buses near Seattle](docs/results.md) are the best evidence. Cities differ, though, and the hardest
part is routes that share roads. These figures come from 300 **simulated** buses with noisy GPS, lost
pings and uneven traffic. For Hyderabad, they drive the real published route map.

| | Made-up city | Hyderabad, ping every 20 s | Hyderabad, ping every 60 s |
| --- | --- | --- | --- |
| Routes on the map | 7 | 1,031 | 1,031 |
| Exact route given after 15 minutes | 91% of buses | 9% | 8% |
| Exact route correct, when given | 99.7% | 100% (of 65) | 96% (of 46) |
| Stop calls in the next 15 minutes that were predicted | 84% | 42% | 28% |
| Predicted stops that were on the bus's route | 99.8% | 97% | 95% |
| Typical (median) arrival error | 61 s | 91 s | 89 s |
| Same, assuming a fixed 15 km/h | 96 s | 253 s | 271 s |

The low 9% is what Hyderabad looks like from GPS alone: over a thousand routes, many of them
sharing most of their roads. That is why busping can still give arrival times without knowing the
exact route.

To try the simulation on any city whose GTFS has route shapes:

```sh
npx github:azizvirani786687-del/busping evaluate --gtfs city.zip --buses 300 --interval 60
```

## How it works

1. Trips with the same route, direction, line and stops are merged into patterns.
2. Each GPS ping is compared with every line that passes nearby.
3. For each line, a hidden Markov model asks how well it explains the whole recent track: were the
   pings close to it, and did the bus move along it in the right direction and by the right distance?
   A bus may finish one trip and start another at any point.
4. The scores become probabilities, with "none of these routes" as one of the options.
5. Arrival times start from the timetable's running times and are adjusted to how fast this bus has
   actually been going.

## Known limits

- For the first few minutes of a new trip, the route is often unknown and more often wrong.
- Two routes on the same road cannot be told apart by GPS until they split.
- busping finds the route, not the exact timetabled trip.
- Where the GTFS has no shapes, stops are joined with straight lines, which is less accurate.
- Large cities need memory: Hyderabad's timetable takes about 700 MB while loading.

## Help out

The most useful thing now is trying it on a real city and
[saying what went wrong](https://github.com/azizvirani786687-del/busping/issues). See
[CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE)
