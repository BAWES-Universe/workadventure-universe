// Run from play with "node scripts/test-preview-motion.mjs". No Universe or Orbit connection.
// A small VP8 sample is generated here to keep this independent of installed H.264 codecs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { build } from "esbuild";
const sample = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=480x288:rate=15:duration=4",
    "-an",
    "-threads",
    "2",
    "-c:v",
    "libvpx",
    "-deadline",
    "realtime",
    "-f",
    "webm",
    "-",
]);
const script = (
    await build({
        entryPoints: ["src/front/Artifacts/previewMotion.ts"],
        write: false,
        bundle: true,
        globalName: "fixture",
        format: "iife",
    })
).outputFiles[0].text;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ["--disable-dev-shm-usage"] });
try {
    const page = await browser.newPage({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
    const cdp = await page.context().newCDPSession(page);
    const queries = [];
    await page.route("**/*", (r) => {
        queries.push(r.request().url());
        return r.fulfill({ contentType: "video/webm", body: sample });
    });
    await page.setContent(
        '<meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0}button{width:190px;height:120px;margin:2px;touch-action:manipulation;user-select:none}span,video{display:block;width:160px;height:96px}</style>'
    );
    await page.addScriptTag({ content: script });
    await page.evaluate(() => {
        window.results = { opened: 0, maxPlaying: 0, whileScrolling: 0, hiddenLoads: 0 };
        window.trace = [];
        for (const type of [
            "pointerdown",
            "pointerup",
            "pointercancel",
            "click",
            "contextmenu",
            "touchstart",
            "touchend",
        ])
            window.addEventListener(
                type,
                (e) =>
                    window.trace.push([
                        e.type,
                        Math.round(e.timeStamp),
                        e.detail,
                        document.querySelectorAll("[data-looking]").length,
                    ]),
                true
            );
        const unload = [];
        for (let i = 0; i < 100; i++) {
            const host = document.createElement("button");
            host.innerHTML = '<span><video muted playsinline preload="none"></video></span>';
            document.body.append(host);
            host.onclick = () => window.results.opened++;
            const box = host.firstChild;
            const video = box.firstChild;
            video.onplay = () => {
                window.results.maxPlaying = Math.max(
                    window.results.maxPlaying,
                    [...document.querySelectorAll("video")].filter((v) => !v.paused).length
                );
                const rect = box.getBoundingClientRect();
                if (rect.top < 0 || rect.bottom > innerHeight) window.results.hiddenLoads++;
            };
            unload.push(
                fixture.previewMotion(box, {
                    key: String(i),
                    chat: false,
                    passive: false,
                    clip: "https://fixture.invalid/" + i + ".webm",
                })
            );
        }
        document.addEventListener("scroll", () => {
            if (document.querySelector("[data-playing]")) window.results.whileScrolling++;
        });
        window.closeCards = () => unload.forEach((a) => a.destroy());
    });
    const touch = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
    const down = () => touch("touchStart", [{ x: 70, y: 60, id: 1 }]);
    const up = () => touch("touchEnd", []);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const stats = () => page.evaluate(() => window.results);
    await wait(630);
    assert.equal(queries.length, 0);
    let opened = 0;
    for (const ms of [40, 150, 350, 450, 700, 1800, 40]) {
        const pressed = down();
        await wait(ms);
        await pressed;
        if (ms >= 500) {
            assert.equal(await page.locator("[data-looking]").count(), 1);
            assert.equal(await page.locator("[data-playing]").count(), 1);
        }
        await up();
        await wait(60);
        if (ms < 500) opened++;
        const trace = await page.evaluate(() => window.trace.splice(0));
        console.log(ms, trace.find((t) => t[0] === "pointerup")[1] - trace.find((t) => t[0] === "pointerdown")[1]);
        assert.equal((await stats()).opened, opened, "hold " + ms);
    }
    await down();
    await touch("touchStart", [
        { x: 70, y: 60, id: 1 },
        { x: 240, y: 65, id: 2 },
    ]);
    await up();
    await wait(80);
    assert.equal((await stats()).opened, opened);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await page.evaluate(() => window.scrollTo(0, 240));
    await wait(1050);
    assert.equal(await page.locator("[data-playing]").count(), 1);
    for (let i = 0; i < 50; i++) {
        const x = 35 + ((i * 73) % 300),
            y = 330 + ((i * 79) % 230);
        await touch("touchStart", [{ x, y, id: 1 }]);
        await touch("touchMove", [{ x: x + 14, y: y - 65, id: 1 }]);
        await touch("touchMove", [{ x: x + 19, y: y - 115, id: 1 }]);
        await up();
    }
    await wait(500);
    const result = await stats();
    assert.deepEqual(result, { opened, maxPlaying: 1, whileScrolling: 0, hiddenLoads: 0 });
    await page.evaluate(() => window.closeCards());
    assert.equal(await page.locator("video[src]").count(), 0);
    console.log(result);
} finally {
    await browser.close();
}
