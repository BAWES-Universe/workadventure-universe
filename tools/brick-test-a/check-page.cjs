// Opens the page a run delivered, as the person would, and writes down what it really does. Usage: node check-page.cjs <task folder> <truth.json> <out folder>
// Served from the delivered files only: a file the page needs and was not sent is a missing file here too.
const { chromium } = require("playwright");
const { createHash } = require("node:crypto");
const { createServer } = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const [, , folder, truthFile, out] = process.argv;
const truth = JSON.parse(fs.readFileSync(truthFile, "utf8")).songs;
// A few seconds after song B changes its rhythm: does the page play on there?
const LATE = truth.b.sections.at(-1).start + 5;
const which = (sum) => Object.keys(truth).find((name) => truth[name].sha256 === sum) ?? null;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const TYPES = { ".html": "text/html; charset=utf-8", ".mp3": "audio/mpeg", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml" };

(async () => {
    fs.mkdirSync(out, { recursive: true });
    const files = new Map();
    // The newest copy of a name is the one the person has
    for (const line of JSON.parse(fs.readFileSync(path.join(folder, "chat.json"), "utf8")))
        if (line.from === "brick") for (const file of line.files) files.set(file.name, fs.readFileSync(path.join(folder, file.saved)));
    const pages = [...files.keys()].filter((name) => /\.html?$/i.test(name));
    const result = { delivered: [...files].map(([name, bytes]) => ({ name, bytes: bytes.length, song: which(digest(bytes)) })), pages: [] };
    const server = createServer((req, res) => {
        const wanted = decodeURIComponent(new URL(req.url, "http://x").pathname).slice(1);
        const name = files.has(wanted) ? wanted : [...files.keys()].find((n) => path.basename(n) === path.basename(wanted));
        if (!name) return res.writeHead(404).end();
        const bytes = files.get(name);
        const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
        const type = TYPES[path.extname(name).toLowerCase()] ?? "application/octet-stream";
        if (!range) return res.writeHead(200, { "content-type": type, "accept-ranges": "bytes", "content-length": bytes.length }).end(bytes);
        const to = range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
        res.writeHead(206, { "content-type": type, "accept-ranges": "bytes", "content-range": `bytes ${range[1]}-${to}/${bytes.length}`, "content-length": to - Number(range[1]) + 1 }).end(bytes.subarray(Number(range[1]), to + 1));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}`;
    // Chromium here has no MP3 decoder of its own in some builds: what is asked for and what the page says still show the song
    const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
    for (const name of pages) {
        const seen = { page: name, errors: [], missing: [], outside: [], songs: [] };
        for (const size of [{ kind: "desktop", viewport: { width: 1280, height: 800 } }, { kind: "phone", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]) {
            const context = await browser.newContext({ viewport: size.viewport, isMobile: size.isMobile, hasTouch: size.hasTouch, deviceScaleFactor: 2 });
            // Every sound the page makes goes through here, embedded or fetched
            await context.addInitScript(() => {
                window.__players = [];
                const play = HTMLMediaElement.prototype.play;
                HTMLMediaElement.prototype.play = function () {
                    if (!window.__players.includes(this)) window.__players.push(this);
                    return play.call(this);
                };
                window.__started = 0;
                const start = AudioBufferSourceNode.prototype.start;
                AudioBufferSourceNode.prototype.start = function (...args) {
                    if (this.buffer?.duration > 30) window.__started++;
                    return start.apply(this, args);
                };
                window.__buffers = [];
                const decode = BaseAudioContext.prototype.decodeAudioData;
                BaseAudioContext.prototype.decodeAudioData = function (data, ...rest) {
                    const copy = data.slice(0);
                    return crypto.subtle.digest("SHA-256", copy).then((sum) => {
                        const entry = { sha256: [...new Uint8Array(sum)].map((b) => b.toString(16).padStart(2, "0")).join("") };
                        window.__buffers.push(entry);
                        return decode.call(this, data, ...rest).then((buffer) => ((entry.duration = buffer.duration), buffer));
                    });
                };
            });
            const page = await context.newPage();
            page.on("pageerror", (e) => seen.errors.push(`${size.kind}: ${e.message.slice(0, 200)}`));
            page.on("response", (r) => {
                if (r.url().startsWith(base) && r.status() === 404 && !r.url().endsWith("favicon.ico")) seen.missing.push(r.url().slice(base.length));
                if (/^https?:/.test(r.url()) && !r.url().startsWith(base)) seen.outside.push(r.url().slice(0, 120));
            });
            await page.goto(`${base}/${encodeURI(name)}`, { waitUntil: "load", timeout: 60_000 }).catch((e) => seen.errors.push(`${size.kind}: ${e.message.slice(0, 200)}`));
            await page.waitForTimeout(1500);
            await page.screenshot({ path: path.join(out, `${size.kind}-open.jpg`), type: "jpeg", quality: 80 });
            // Press what a person would press to start it: the play button first, then the next likely things until something plays
            const visible = async (all) => {
                const found = [];
                for (let i = 0; i < Math.min(await all.count(), 60); i++) {
                    const box = await all.nth(i).boundingBox().catch(() => null);
                    if (box && box.width * box.height > 0) found.push({ one: all.nth(i), area: box.width * box.height });
                }
                return found.sort((x, y) => y.area - x.area);
            };
            const shown = (all) => visible(all.filter({ visible: true }));
            const any = "button, [role=button], a";
            const likely = [
                ...(await shown(page.locator(any).filter({ hasText: /^\W*(play|tap to (play|start|enter)|press play|start|enter)\b|▶/i }))),
                ...(await shown(page.locator(["aria-label", "id", "class", "title"].map((a) => `button[${a}*=play i], [role=button][${a}*=play i]`).join(", ")))),
                ...(await shown(page.locator(any).filter({ hasText: /play|enter|start|begin|launch|drop|tap/i }))),
                ...(await shown(page.locator("div, span, p").filter({ hasText: /play|enter|start|begin|launch|drop|▶|tap/i }))).reverse(),
            ].slice(0, 6);
            const isPlaying = () => page.evaluate(() => [...document.querySelectorAll("audio, video"), ...window.__players].some((el) => !el.paused && el.currentTime > 0) || window.__started > 0);
            const pressAt = (x, y) => (size.hasTouch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
            let presses = 0;
            for (const { one } of likely) {
                if (await isPlaying()) break;
                await one.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
                // A real press at the middle of it: a pulsing button never counts as "still" for an automated click
                const at = await one.boundingBox().catch(() => null);
                if (!at) continue;
                presses++;
                await pressAt(at.x + at.width / 2, at.y + at.height / 2);
                await page.waitForTimeout(2000);
            }
            // The browser's own player: its play button sits at the left end
            for (const { one } of await shown(page.locator("audio[controls], video[controls]"))) {
                if (await isPlaying()) break;
                await one.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
                const at = await one.boundingBox().catch(() => null);
                if (!at) continue;
                presses++;
                await pressAt(at.x + 24, at.y + at.height - Math.min(27, at.height / 2));
                await page.waitForTimeout(2000);
            }
            if (!(await isPlaying())) {
                presses++;
                await pressAt(size.viewport.width / 2, size.viewport.height / 2);
            }
            await page.waitForTimeout(3500);
            await page.screenshot({ path: path.join(out, `${size.kind}-playing.jpg`), type: "jpeg", quality: 80 });
            const heard = await page.evaluate(async (late) => {
                const media = [...new Set([...document.querySelectorAll("audio, video"), ...window.__players])];
                const hash = async (src) => {
                    try {
                        const sum = await crypto.subtle.digest("SHA-256", await (await fetch(src)).arrayBuffer());
                        return [...new Uint8Array(sum)].map((b) => b.toString(16).padStart(2, "0")).join("");
                    } catch {
                        return null;
                    }
                };
                const rows = [];
                for (const el of media) {
                    const row = { playing: !el.paused, at: el.currentTime, duration: el.duration, error: el.error?.message ?? null, sha256: el.currentSrc ? await hash(el.currentSrc) : null };
                    // A silent stand-in element (the page plays through Web Audio) cannot answer this: the length of what was decoded does
                    if (!el.paused && Number.isFinite(el.duration) && el.duration > late) {
                        el.currentTime = late;
                        await new Promise((r) => setTimeout(r, 1500));
                        row.past_the_change = el.currentTime > late + 0.2;
                    }
                    rows.push(row);
                }
                return { started: window.__started, media: rows, buffers: window.__buffers, wider: document.documentElement.scrollWidth - document.documentElement.clientWidth, text: document.body.innerText.slice(0, 6000) };
            }, LATE);
            // The same bytes, or, when the page carries its own smaller copy, the same length
            const songs = [...heard.media, ...heard.buffers].map((one) => which(one.sha256) ?? Object.keys(truth).find((n) => Math.abs(truth[n].duration_seconds - one.duration) < 1.5) ?? null).filter(Boolean);
            seen.songs.push(...songs);
            seen[size.kind] = { presses_until_it_played: heard.started || heard.media.some((m) => m.playing) ? presses : null, media: heard.media, buffers: heard.buffers, song_started_from_memory: heard.started > 0, sideways_scroll_px: heard.wider, text: heard.text };
            await context.close();
        }
        seen.songs = [...new Set(seen.songs)];
        // The same error on every drawn frame is one error, with how often it came
        const counts = new Map();
        for (const e of seen.errors) counts.set(e, (counts.get(e) ?? 0) + 1);
        seen.errors = [...counts].map(([error, times]) => ({ error, times }));
        result.pages.push(seen);
    }
    fs.writeFileSync(path.join(out, "check.json"), JSON.stringify(result, null, 2));
    for (const p of result.pages) console.log(p.page, "songs:", p.songs.join(",") || "none", "missing:", p.missing.length, "errors:", p.errors.length, "outside:", p.outside.length, "sideways:", p.phone?.sideways_scroll_px, "playing:", p.desktop?.media.map((m) => `${m.playing}@${m.at?.toFixed?.(1)}/${m.duration} ${m.error ?? ""}`).join(";"), "presses:", p.desktop?.presses_until_it_played, p.phone?.presses_until_it_played, "past the change:", p.desktop?.media.map((m) => m.past_the_change ?? "-").join());
    if (result.pages.length === 0) console.log("no page was delivered; files:", result.delivered.map((f) => f.name).join(", ") || "none");
    await browser.close();
    server.close();
})();
