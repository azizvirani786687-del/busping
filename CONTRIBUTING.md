# Contributing

Bug reports, questions and pull requests are welcome. Reports from real cities help most: tell us
the GTFS you used, how often your buses report, and what busping got wrong.

- Run `npm test` before you open a pull request. Clone the repository first; there is nothing to
  install.
- If you change the matching or the arrival times, run `npm run evaluate` before and after, and put
  both results in the pull request.
- Please keep the library free of dependencies.
- Do not commit GTFS files, recorded bus positions, API keys or tokens. Most feeds have terms that
  do not allow their data to be copied here.
