# Changes

## 0.2.0

- Tested on real buses for the first time. See [the results](docs/results.md).
- Fixed: after turning round at the end of a route, a bus was often shown going the old way.
- A bus that has reached the end of its route is now `waiting` until its next trip can be recognised.
- New: `busping record` saves a live feed, and `busping score` measures accuracy on it.
- New: [a five-minute guide](docs/try-your-city.md) to trying busping on your own city.

## 0.1.0

- First version: route matching, arrival times, stale and frozen feed checks, and a demo map.
