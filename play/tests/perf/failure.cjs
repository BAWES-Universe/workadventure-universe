/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/unbound-method, listeners/no-missing-remove-event-listener, listeners/no-inline-function-event-listener -- a Node script that measures loading, run by hand; not app code */
// Exercise a real failed chunk response and the next attempt with a clean Matrix account.
const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const { resolve } = require("node:path");
const { chromium } = require("playwright-core");
const dist = resolve(process.argv[2]);
const port = Number(process.argv[3] || 18371);
async function verify() {
    const server = fork(resolve(__dirname, "server.cjs"), [port, dist], {
        stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    let browser;
    try {
        const [room] = await Promise.race([
            once(server, "message"),
            once(server, "exit").then(() => {
                throw Error("Fixture failed to start");
            }),
        ]);
        browser = await chromium.launch({
            executablePath: process.argv[4],
            args: [
                "--enable-unsafe-swiftshader",
                "--use-gl=angle",
                "--use-angle=swiftshader",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                "--disable-background-networking",
            ],
        });
        const context = await browser.newContext({ serviceWorkers: "block" });
        const page = await context.newPage();
        const attempts = [];
        let sync = false;
        const errors = [];
        page.on("pageerror", () => errors.push("pageerror"));
        page.on("request", (r) => {
            if (new URL(r.url()).pathname.endsWith("/sync")) sync = true;
        });
        await page.route(/\/assets\/matrix-crypto-[^/]+\.js(?:\?.*)?$/, async (route) => {
            attempts.push(new URL(route.request().url()).searchParams.get("retry"));
            if (attempts.length === 1) await route.abort("failed");
            else await route.continue();
        });
        await page.goto(room + "?mode=member", { waitUntil: "commit" });
        await page.waitForFunction(
            () => document.querySelector("#boot-splash .boot-splash-fill")?.style.width === "100%"
        );
        await page.evaluate(() => window.e2eHooks.waitForNextFrame());
        assert.deepEqual(attempts, [null], "the room must open even before retry");
        assert(!sync);
        await page.waitForRequest((r) => new URL(r.url()).pathname.endsWith("/sync"));
        assert.deepEqual(attempts, [null, "1"]);
        assert.deepEqual(errors, []);
        await page.evaluate(() => window.e2eHooks.waitForNextFrame());
        console.log("PASS Room playable after a failed download. One fresh URL and Matrix sync without reloading.");
    } finally {
        await browser?.close();
        server.kill();
    }
}
verify().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
