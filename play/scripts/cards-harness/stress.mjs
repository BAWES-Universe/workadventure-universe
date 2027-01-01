import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { bundle } from "./components.mjs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";

const cardBytes = (key) => readFileSync(new URL("./fixtures/" + key + ".webp", import.meta.url));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ["--disable-dev-shm-usage"] });
const sample = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=480x288:rate=15:duration=4",
    "-an",
    "-threads",
    "1",
    "-c:v",
    "libvpx",
    "-deadline",
    "realtime",
    "-f",
    "webm",
    "-",
]);
const card = cardBytes("en");
try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    page.on("pageerror", (err) => {
        throw err;
    });
    const cdp = await page.context().newCDPSession(page);
    const queries = [];
    await page.route("**/*", async (r) => {
        const u = r.request().url();
        if (!u.startsWith("https://sample.invalid/")) return r.abort();
        if (u.endsWith("webm")) {
            queries.push(u);
            return r.fulfill({ contentType: "video/webm", body: sample });
        }
        await page.waitForTimeout(240).catch(() => {});
        return r.fulfill({ contentType: "image/webp", body: card });
    });
    await page.setContent(
        '<meta name="viewport" content="width=device-width,initial-scale=1"><html lang="en"><style>body{margin:0;color:#fff;background:#222;font:14px Arial}main{padding:15px}*{box-sizing:border-box}</style><body><main></main></body>'
    );
    await page.evaluate(() => {
        window.view = "discover";
        window.shelves = [{ id: "new", slug: "new", label: { en: "New", ar: "" } }];
        window.items = Array.from({ length: 100 }, (_, i) => ({
            listingId: String(i),
            subjectId: String(i),
            version: 1,
            title: "Preview " + i,
            line: "Card " + i,
            kind: "artifact",
            artifactKind: "app",
            makerName: "Sara",
            brickName: "Brick",
            makerHandle: null,
            listedAt: new Date().toISOString(),
            pictures: { card: "https://sample.invalid/" + i + ".webp", clip: "https://sample.invalid/" + i + ".webm" },
        }));
        window.metrics = { loaded: 0, offscreen: 0, maxPlaying: 0, whileScrolling: 0, cls: 0 };
        document.addEventListener(
            "loadstart",
            (e) => {
                const v = e.target;
                if (v.tagName !== "VIDEO" || !v.getAttribute("src")) return;
                window.metrics.loaded++;
                const r = v.parentNode.getBoundingClientRect();
                if (r.top < 0 || r.bottom > innerHeight) window.metrics.offscreen++;
            },
            true
        );
        document.addEventListener(
            "play",
            () => {
                window.metrics.maxPlaying = Math.max(
                    window.metrics.maxPlaying,
                    [...document.querySelectorAll("video")].filter((v) => !v.paused).length
                );
            },
            true
        );
        document.addEventListener("scroll", () => {
            if (document.querySelector("[data-playing]")) window.metrics.whileScrolling++;
        });
        window.checkLayout = () =>
            new PerformanceObserver((list) => {
                for (const e of list.getEntries()) if (!e.hadRecentInput) window.metrics.cls += e.value;
            }).observe({ type: "layout-shift" });
    });
    const heap = async () => {
        await cdp.send("HeapProfiler.collectGarbage");
        const { usedSize } = await cdp.send("Runtime.getHeapUsage");
        return Math.round(usedSize / 1024);
    };
    const before = await heap();
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.getByTestId("discoverAllNew").click();
    await page.getByTestId("discoverOpen").nth(99).waitFor({ state: "attached" });
    await page.evaluate(() => window.checkLayout());
    const height = await page.evaluate(() => document.body.scrollHeight);
    await page.waitForTimeout(1300);
    assert.equal(queries.length, 0);
    const after = await heap();
    for (const position of [300, 2400, 5700, 8500]) {
        await page.evaluate((y) => scrollTo(0, y), position);
        await page.waitForTimeout(1400);
    }
    await page.evaluate(() => {
        window.metrics.finalHeight = document.body.scrollHeight;
        window.samplePage.$destroy();
        window.samplePage = undefined;
    });
    await page.waitForTimeout(500);
    const results = await page.evaluate(() => ({
        ...window.metrics,
        remainingSources: document.querySelectorAll("video[src]").length,
        remainingCards: document.querySelectorAll(".discover-card").length,
    }));
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    const closed = await heap();
    console.log(
        JSON.stringify({
            beforeKiB: before,
            openKiB: after,
            closedKiB: closed,
            requests: queries.length,
            height,
            ...results,
        })
    );
    assert.equal(results.remainingSources, 0);
    assert.equal(results.remainingCards, 0);
    assert.equal(results.finalHeight, height);
    assert.equal(results.cls, 0);
    assert.equal(results.offscreen, 0);
    assert.equal(results.maxPlaying, 1);
    assert.equal(results.whileScrolling, 0);
} finally {
    await browser.close();
}
