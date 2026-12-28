# Results on real buses

On 28 December 2026 we hid the route of every bus in two live feeds near Seattle, let busping work it
out from the positions alone, and compared. After 15 minutes of watching a trip, busping named an
exact route and direction for 70% of buses, and 98.6% of those were right.

| | King County Metro | Community Transit |
| --- | --- | --- |
| Buses checked 15 minutes into a trip | 660 | 146 |
| Exact route and direction given | 73% | 58% |
| Correct, when given | 98.8% | 97.6% |
| Stop calls in the next 15 minutes that were predicted | 65% | 62% |
| Predicted stops that were on the bus's route | 98.7% | 99.2% |
| Typical (median) arrival error | 65 s | 81 s |
| 9 in 10 arrival errors were under | 212 s | 256 s |
| Typical error if you assume a fixed 15 km/h | 207 s | 391 s |
| Arrivals inside the range busping gave | 79% | 71% |

## It gets better as it watches

Each cell is the share of buses given an exact route, then how many of those were right.

| Minutes into the trip | King County Metro | Community Transit |
| --- | --- | --- |
| 3 | 32%, 94.7% right | 21%, 97.4% right |
| 5 | 48%, 94.8% right | 29%, 96.1% right |
| 10 | 64%, 97.8% right | 42%, 94.0% right |
| 15 | 73%, 98.8% right | 58%, 97.6% right |
| 20 | 80%, 99.3% right | 68%, 94.1% right |

The other buses were listed with several possible routes, or were still marked as unknown. Community
Transit's figures rest on 39 to 85 named buses per row, so a few buses move them by several points.

## What it gets wrong

- **The start of a trip.** The most common mistakes were pairs such as routes 1 and 14, or 2 and 13.
  These look like buses that finish one route and carry on as another. busping can keep the
  old route, or pick up the new one, a few minutes too early or late.
- **Direction near the end of a route.** Where a bus loops round to turn back, the two directions share
  roads for a while.
- **Similar routes.** Route 333 was taken for 331, and 107 for 101, while they shared a road.

## What the first test found

The first version had only ever seen simulated buses. On real ones, 7% of the King County Metro
routes it named were wrong 15 minutes into a trip, and 25% were wrong at 3 minutes. After a bus turned
round, its long outward trip outweighed the first minutes of the return. The simulated buses never
turned round, so simulation could not show this. Version 0.2.0 fixes it.

## How it was tested

- Positions were saved every 15 seconds from 12:12 to 12:56 local time on a Monday between Christmas
  and New Year. Other days, rush hours and cities may give different results.
- The fix was made using recordings made earlier the same day. The figures above come only from
  buses recorded after the last change to the matching.
- The answer key is the trip each bus reported. Some buses may have reported the wrong one.
- One bus can be counted in several rows, and again on its next trip.
- Real arrival times were read off each bus's own track, so they carry a few seconds of error.
- Trips that spent over 30% of their time away from their stated line, such as on a detour, were left out.

The recordings are not in this repository. [Try your city](try-your-city.md) shows how to run the
same test yourself with `busping record` and `busping score`.

King County Metro data provided by permission of King County. Community Transit data comes from its
[open data page](https://www.communitytransit.org/OpenData). Neither agency is connected with busping or
endorses it.
