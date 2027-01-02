# Time a playable room

Run this locally on demand from the Game repository root. Use the normal Play workspace build prerequisites, including the generated messages, iframe API and typesafe i18n. Install the repository's tests workspace too for Playwright. Use a local checkout without deployment credentials or Sentry upload settings.

```sh
npx playwright install chromium
node play/tests/perf/run.cjs /tmp/universe-load
```

The runner builds two modern production bundles with the project's Vite config. The second build adds one User Timing mark to the app entry. Source files and the regular output directory stay untouched. The output directory receives two builds, a module and chunk size report in each bundle.json, and result.json with the browser version, throttling, raw trials, median and nearest-rank p75. Each scenario has three observations so p75 is the largest. Compare on the same host and browser with similar CPU load. Use the data as lab measurements only.

To reuse two built directories, or use an installed Chromium, pass absolute paths as follows. The last argument is for a branch that has split Matrix encryption. It fails on a guest request, a missing member request or a missing crypto module.

```sh
node play/tests/perf/run.cjs /tmp/check /tmp/universe-load/current /tmp/universe-load/release 18370 /path/to/chromium --verify-split
node play/tests/perf/failure.cjs /tmp/universe-load/current 18371 /path/to/chromium
```

The second command is for the encryption PR. It aborts the first crypto request, proves a real game frame runs before retry, then requires one fresh download and a Matrix sync on the same page. Its interception disables HTTP caching, so it is separate from the timed trials.

Every trial requires all eight stage marks. Only when supplying two old builds from before measurement existed, replace `--verify-split` in the first command with `--baseline` to let the fixture use the loading bar clock.

## Fixture and clocks

The production front end runs on loopback with an invented map, avatar, room, sign-in and Matrix service. It accepts a join over WebSocket and sends empty sync responses. A fresh browser context starts each trial. Cold, warm and rebuilt navigations reuse the same origin within that trial. The HTML revalidates, the assets have a fresh cache lifetime, service workers are disabled and external hosts are blocked. There is no request interception in timed runs. Short trials test file reuse across releases, while the pusher unit tests check long-term response headers.

Throttling matches [DevTools Fast 4G](https://github.com/ChromeDevTools/devtools-frontend/blob/main/front_end/core/sdk/NetworkManager.ts#L771-L781), including its latency and throughput adjustments. The game marks the first successful scene, with chat marking the end of its bounded wait. For an uninstrumented baseline only, the runner watches the join bar fill to 100% at gameLoaded. Every load also needs a room socket and a Phaser frame. Members must reach sync. Resource Timing totals count JS, CSS and WASM transferred through ready under /assets. Crypto counts include requests served from cache. The telemetry event uses only the initial module, module preloads and stylesheet links, so its byte total can be lower.

LCP is the latest browser-reported candidate around ready and can be absent. The [2.5 and 4 second thresholds](https://github.com/GoogleChrome/web-vitals/blob/main/src/onLCP.ts) describe LCP. Ready-to-play uses its own clock. The fixture does not time real identity, pusher or Orbit services. Compare those with separate handler tests.

## Slow phone

Append `--slow-phone` to the supplied-build command. This uses a 390 × 844 mobile viewport, Android user agent, touch, a device scale factor of 2 and a 4× CPU slowdown. The Fast 4G profile stays the same. For before and after comparisons the ready column uses the bar reaching 100% on both builds. The instrumented build still has to produce all eight marks and records their times separately in each row. Use `--baseline` only on the earlier build without instrumentation.
