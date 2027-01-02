/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/unbound-method, listeners/no-missing-remove-event-listener, listeners/no-inline-function-event-listener, no-await-in-loop -- a Node script that measures loading, run by hand; not app code */
// A real production bundle, an invented room and a loopback-only pusher/Matrix fixture.
const fs = require("node:fs");
const { resolve } = require("node:path");
const { fork, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { gzipSync } = require("node:zlib");
const assert = require("node:assert/strict");
const { chromium } = require("playwright-core");
const play = resolve(__dirname, "../..");
const run = resolve(process.argv[2] || "load-results");
const before = resolve(process.argv[3] || run + "/current");
const after = resolve(process.argv[4] || run + "/release");
const port = Number(process.argv[5] || 18370);
fs.mkdirSync(run, { recursive: true });
if (!process.argv[3])
    for (const [dir, mode] of [
        [before, "current"],
        [after, "release"],
    ]) {
        execFileSync(process.execPath, [resolve(__dirname, "builder.mjs"), play, dir, mode], {
            stdio: "inherit",
            cwd: play,
            env: {
                ...process.env,
                NODE_ENV: "production",
                GENERATE_SOURCEMAP: "false",
                DISABLE_LEGACY_BROWSERS: "true",
            },
        });
    }
// https://github.com/ChromeDevTools/devtools-frontend/blob/main/front_end/core/sdk/NetworkManager.ts#L771-L781
// Fast4GConditions, including DevTools' adjustment factors.
const phone = process.argv.includes("--slow-phone");
const cpuSlowdown = phone ? 4 : 1;
const viewport = phone ? { width: 390, height: 844 } : { width: 1120, height: 720 };
const profile = {
    offline: false,
    latency: 60 * 2.75,
    downloadThroughput: (9000000 / 8) * 0.9,
    uploadThroughput: (1500000 / 8) * 0.9,
};
function report(dir) {
    const chunks = JSON.parse(fs.readFileSync(dir + "/bundle.json"));
    const crypto = chunks
        .filter((c) => c.modules.some(([id]) => id.includes("matrix-sdk-crypto-wasm")))
        .map((c) => c.name);
    const sizes = chunks
        .map((c) => {
            const body = fs.readFileSync(resolve(dir, c.name));
            return { file: c.name, entry: c.entry, raw: body.length, gzip: gzipSync(body).length };
        })
        .sort((a, b) => b.raw - a.raw);
    return { crypto, sizes };
}
const quantile = (list, q) => [...list].sort((a, b) => a - b)[Math.ceil(list.length * q) - 1];
const scenarios = ["cold", "warm", "after"];
function summary(rows) {
    return ["guest", "member"].flatMap((account) =>
        scenarios.map((scenario) => {
            const data = rows.filter((r) => r.account === account && r.scenario === scenario);
            const p = (k, q = 0.5) =>
                data.every((r) => r[k] != null)
                    ? quantile(
                          data.map((r) => r[k]),
                          q
                      )
                    : null;
            return {
                account,
                scenario,
                n: data.length,
                median: p("ready"),
                p75: p("ready", 0.75),
                LCP75: p("lcp", 0.75),
                jsCss: p("bytes"),
                crypto: p("crypto"),
                chatLast: data.filter((r) => r.last === "chat").length,
            };
        })
    );
}
async function start() {
    const builds = { before: report(before), after: report(after) };
    const rows = [];
    const server = fork(resolve(__dirname, "server.cjs"), [port, before, after], {
        stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    let browser;
    try {
        const [room] = await Promise.race([
            once(server, "message"),
            once(server, "exit").then(() => {
                throw Error("Could not start local fixture");
            }),
        ]);
        const change = async (scenario) => {
            server.send(scenario);
            await once(server, "message");
        };
        browser = await chromium.launch({
            executablePath: process.argv[6],
            args: [
                "--enable-unsafe-swiftshader",
                "--use-gl=angle",
                "--use-angle=swiftshader",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                "--disable-background-networking",
            ],
        });
        for (let pass = 1; pass <= 3; pass++)
            for (const account of ["guest", "member"]) {
                const context = await browser.newContext({
                    viewport,
                    ...(phone
                        ? {
                              screen: viewport,
                              isMobile: true,
                              hasTouch: true,
                              deviceScaleFactor: 2,
                              userAgent: `Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Mobile Safari/537.36`,
                          }
                        : {}),
                    serviceWorkers: "block",
                });
                const page = await context.newPage();
                const cdp = await context.newCDPSession(page);
                if (phone) await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpuSlowdown });
                await cdp.send("Network.enable");
                await cdp.send("Network.emulateNetworkConditions", profile);
                await page.addInitScript(() => {
                    performance.setResourceTimingBufferSize(2000);
                    new PerformanceObserver((l) => {
                        window.latestPaint = l.getEntries().at(-1).startTime;
                    }).observe({ type: "largest-contentful-paint", buffered: true });
                    // The old game lacks the ready mark. Only gameLoaded fills the boot bar, never a timeout.
                    new MutationObserver(() => {
                        if (
                            !window.shown &&
                            document.querySelector("#boot-splash .boot-splash-fill")?.style.width === "100%"
                        )
                            window.shown = performance.now();
                    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["style"] });
                });
                const urls = new Set();
                let sync = false,
                    joined = false,
                    errors = 0;
                page.on("pageerror", () => errors++);
                page.on("websocket", (w) => {
                    if (new URL(w.url()).pathname === "/ws/room") joined = true;
                });
                page.on("request", (r) => {
                    let path = new URL(r.url()).pathname;
                    if (path.endsWith("/sync")) sync = true;
                    if (path.startsWith("/assets/")) urls.add(path.slice(1));
                });
                for (const scenario of scenarios) {
                    await change(scenario);
                    await page.goto("about:blank");
                    urls.clear();
                    joined = false;
                    sync = false;
                    errors = 0;
                    await page.goto(room + "?mode=" + account, { waitUntil: "commit" });
                    await page.waitForFunction(() => window.shown > 0, {}, { timeout: 60000 });
                    await page.evaluate(() => window.e2eHooks.waitForNextFrame());
                    await page
                        .waitForFunction(() => window.latestPaint > 0, undefined, { timeout: 1000 })
                        .catch(() => {});
                    const result = await page.evaluate((useCommonClock) => {
                        const marks = Object.fromEntries(
                            performance
                                .getEntriesByType("mark")
                                .filter((m) => m.name.startsWith("universe:"))
                                .map((m) => [m.name.slice(9), Math.round(m.startTime)])
                        );
                        // For phone comparisons, time the same bar in both builds. Still require all
                        // stage marks after instrumentation, and preserve their timestamps separately.
                        const bar = Math.round(window.shown);
                        const ready = useCommonClock ? bar : marks.ready ?? bar;
                        const files = performance
                            .getEntriesByType("resource")
                            .filter(
                                (e) =>
                                    /\/assets\/.*\.(?:css|js|wasm)$/.test(new URL(e.name).pathname) &&
                                    e.responseEnd <= ready + 1
                            );
                        const last = ["connection", "scripts", "avatar", "map", "chat"]
                            .filter((s) => marks[s] != null)
                            .sort((a, b) => marks[b] - marks[a])[0];
                        return {
                            ready,
                            marks,
                            last,
                            release: !!performance.getEntriesByName("fixture-release").length,
                            lcp: window.latestPaint ? Math.round(window.latestPaint) : null,
                            bytes: files.reduce((n, e) => n + e.transferSize, 0),
                        };
                    }, phone);
                    // Only a pre-instrumentation build can omit the marks.
                    if (
                        !process.argv[3] ||
                        !process.argv.includes("--baseline") ||
                        process.argv.includes("--verify-split")
                    ) {
                        for (const stage of ["html", "main", "connection", "scripts", "avatar", "map", "chat", "ready"])
                            assert(Number.isFinite(result.marks[stage]), "Missing universe:" + stage);
                    }
                    if (account === "member" && !sync)
                        await page.waitForRequest((r) => new URL(r.url()).pathname.endsWith("/sync"));
                    assert.equal(sync, account === "member");
                    assert(joined);
                    assert.equal(errors, 0);
                    assert.equal(result.release, scenario === "after");
                    const build = scenario === "after" ? builds.after : builds.before;
                    const crypto = build.crypto.filter((file) => urls.has(file)).length;
                    assert(build.crypto.length, "crypto module missing from bundle report");
                    if (process.argv.includes("--verify-split"))
                        assert.equal(crypto > 0, account === "member", "wrong encryption request");
                    const row = { pass, account, scenario, ...result, crypto, errors };
                    rows.push(row);
                    fs.writeFileSync(
                        run + "/result.json",
                        JSON.stringify(
                            {
                                profile,
                                device: { viewport, phone, cpuSlowdown, deviceScaleFactor: phone ? 2 : 1 },
                                chromium: browser.version(),
                                builds,
                                rows,
                                table: summary(rows),
                            },
                            null,
                            2
                        )
                    );
                    console.log(pass, account, scenario, result.ready, result.bytes, crypto, errors, result.last);
                }
                await context.close();
            }
        console.table(summary(rows));
    } finally {
        await browser?.close();
        server.kill();
    }
}
start().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
