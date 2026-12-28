# Try busping on your city

This takes about five minutes, plus an hour of recording if you want to measure accuracy. You need
[Node.js](https://nodejs.org) 20 or newer and [Git](https://git-scm.com).

## 1. Check that it runs

```sh
npx github:azizvirani786687-del/busping demo
```

Answer `y` if npm asks to install it, then open http://localhost:8080/demo/. You should see a made-up
city with moving buses. Press Ctrl+C to stop.

## 2. Find your city's data

You need two addresses, often on the transit operator's "open data" or "developers" page:

- **The timetable**, a GTFS file ending in `.zip`.
- **Live bus positions**, a GTFS-Realtime feed called "vehicle positions", often ending in `.pb`.

The [Mobility Database](https://mobilitydatabase.org) lists many of both. Read the operator's terms
first, and leave the feed alone if they do not allow your use. If the feed needs a key in its address,
do not share that address or put it in a bug report.

## 3. See it live

```sh
npx github:azizvirani786687-del/busping serve --gtfs TIMETABLE --positions POSITIONS
```

Put your two addresses in place of the capitals. A downloaded file works too. Open
http://localhost:8080/demo/ and give it 10 minutes: a bus has to move before its route can be worked out.

## 4. Measure how often it is right

This works if your feed already says which route each bus is on. busping hides that, guesses from
the positions alone, and then compares.

```sh
npx github:azizvirani786687-del/busping record --positions POSITIONS --out my-city --minutes 60
npx github:azizvirani786687-del/busping score --gtfs TIMETABLE --recording my-city
```

Use the timetable that is valid today. An old one makes the results look worse than they are.

## 5. Tell us

[Open an issue](https://github.com/azizvirani786687-del/busping/issues/new) with your city and what
`score` printed, good or bad. Please do not attach the recording: most operators' terms do not allow
their data to be copied.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| `Port 8080 is busy` | Add `--port 8081` |
| `GTFS is missing ...` | The zip is not a GTFS timetable, or it is a zip inside a zip |
| `Not a GTFS-Realtime feed` | The address gives a web page, or the feed is in another format |
| `HTTP 401` or `HTTP 403` | The feed needs a key; see the operator's developer page |
| Every bus stays grey | Check that the timetable and the positions are for the same operator |
| It runs out of memory | Large timetables need more: `NODE_OPTIONS=--max-old-space-size=8192` |
