// Runs on the computer: opens a page once as a person would, on a desktop and a phone, with only the files that will be sent with it,
// in a tab of its own so that what was open stays. Presses play when a song is expected.
// Usage: node open-page.mjs <base64 json {page, files, song}> ; prints one JSON line. The pictures it takes are left in files beside it
// (a command's printed words are cut short).
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const { page: file, files = [], song } = JSON.parse(Buffer.from(process.argv[2], "base64").toString("utf8"));
const PORT = Number(process.env.CDP_PORT ?? 9222);
const TYPES = { ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".webp": "image/webp" };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const sent = new Map([file, ...files].filter((path) => existsSync(path)).map((path) => [basename(path), readFileSync(path)]));
const missing = new Set();
const server = createServer((req, res) => {
    const name = basename(decodeURIComponent(new URL(req.url, "http://x").pathname));
    const bytes = sent.get(name);
    if (!bytes) {
        if (name !== "favicon.ico") missing.add(name);
        return res.writeHead(404).end();
    }
    const type = TYPES[extname(name).toLowerCase()] ?? "application/octet-stream";
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
    if (!range) return res.writeHead(200, { "content-type": type, "accept-ranges": "bytes", "content-length": bytes.length, "cache-control": "no-store" }).end(bytes);
    const to = range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
    res.writeHead(206, { "content-type": type, "accept-ranges": "bytes", "content-range": `bytes ${range[1]}-${to}/${bytes.length}`, "content-length": to - Number(range[1]) + 1, "cache-control": "no-store" }).end(bytes.subarray(Number(range[1]), to + 1));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;
// Orbit leaves pages under this path out of the list of where the browser went: it is the Brick looking at its own work
const base = `${origin}/.universe-check`;

const tab = await (await fetch(`http://127.0.0.1:${PORT}/json/new`, { method: "PUT" })).json();
const socket = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("cannot reach the browser"));
});
let id = 0;
let loaded = () => {};
const waiting = new Map();
const errors = new Map();
const outside = new Set();
socket.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.id) {
        waiting.get(m.id)?.(m);
        waiting.delete(m.id);
    } else if (m.method === "Runtime.exceptionThrown") {
        const d = m.params.exceptionDetails;
        const said = `${(d.exception?.description ?? d.text).split("\n")[0].slice(0, 200)} (line ${d.lineNumber + 1})`;
        errors.set(said, (errors.get(said) ?? 0) + 1);
    } else if (m.method === "Network.requestWillBeSent" && /^https?:/.test(m.params.request.url) && !m.params.request.url.startsWith(origin)) outside.add(m.params.request.url.slice(0, 120));
    else if (m.method === "Page.loadEventFired") loaded();
    else if (m.method === "Page.javascriptDialogOpening") void send("Page.handleJavaScriptDialog", { accept: true });
};
const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
        waiting.set(++id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
        socket.send(JSON.stringify({ id, method, params }));
    });
const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
};
// Every sound the page makes goes through here, embedded, fetched or decoded in memory
const EARS = `(() => {
    window.__media = []; window.__decoded = []; window.__started = 0;
    const hex = async (data) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
    window.__hash = async (src) => { try { return await hex(await (await fetch(src)).arrayBuffer()); } catch { return null; } };
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { if (!__media.includes(this)) __media.push(this); return play.call(this); };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...a) { if (this.buffer?.duration > 20) __started++; return start.apply(this, a); };
    const decode = BaseAudioContext.prototype.decodeAudioData;
    BaseAudioContext.prototype.decodeAudioData = function (data, ...rest) {
        const entry = {}; __decoded.push(entry);
        hex(data.slice(0)).then((sum) => (entry.sha256 = sum));
        return decode.call(this, data, ...rest).then((b) => ((entry.duration = b.duration), b));
    };
    window.__all = () => [...new Set([...document.querySelectorAll("audio, video"), ...__media])];
    window.__playing = () => __started > 0 || __all().some((el) => !el.paused && el.currentTime > 0);
})()`;
const BUTTONS = `(() => {
    const word = /play|start|enter|begin|launch|listen|tap|\\u25b6/i;
    const rows = [];
    for (const el of document.querySelectorAll("button, [role=button], a, audio[controls], div, span")) {
        const box = el.getBoundingClientRect();
        const look = getComputedStyle(el);
        if (box.width * box.height < 100 || look.visibility === "hidden" || look.display === "none" || look.pointerEvents === "none") continue;
        const press = el.matches("button, [role=button], a");
        const own = [el.getAttribute("aria-label"), el.id, el.title, typeof el.className === "string" ? el.className : "", press ? el.innerText : [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(" ")].join(" ");
        if (el.matches("audio")) rows.push({ rank: 2, x: box.left + 24, y: box.top + box.height / 2, area: 0, el });
        else if (word.test(own)) rows.push({ rank: press ? (/play|\\u25b6/i.test(own) ? 0 : 1) : 3, x: box.left + box.width / 2, y: box.top + box.height / 2, area: box.width * box.height, el });
    }
    window.__likely = rows.sort((a, b) => a.rank - b.rank || b.area - a.area).slice(0, 5).map((r) => r.el);
    return __likely.length;
})()`;
const press = async (x, y) => {
    for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
};
const shot = async (scale, width, height) => (await send("Page.captureScreenshot", { format: "jpeg", quality: 55, clip: { x: 0, y: 0, width, height, scale } })).data;
const here = dirname(fileURLToPath(import.meta.url));
const pictures = new Map();
// The last look on each screen is the one that is kept
const picture = async (kind, of, scale, width, height) => {
    const file = join(here, `look-${kind}.jpg`);
    writeFileSync(file, Buffer.from(await shot(scale, width, height), "base64"));
    pictures.set(kind, { of, file: relative(process.cwd(), file) });
};

const want = song ? createHash("sha256").update(readFileSync(song)).digest("hex") : null;
const problems = [];
const seen = {};
try {
    for (const domain of ["Page", "Runtime", "Network"]) await send(`${domain}.enable`);
    await send("Network.setCacheDisabled", { cacheDisabled: true });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: EARS });
    for (const [kind, width, height] of [["desktop", 1280, 800], ["phone", 390, 844]]) {
        await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: kind === "phone" });
        const load = new Promise((r) => (loaded = r));
        await send("Page.navigate", { url: `${base}/${encodeURIComponent(basename(file))}` });
        if ((await Promise.race([load.then(() => true), wait(20_000).then(() => false)])) === false) problems.push(`${kind}: the page had not finished opening after 20 seconds`);
        await wait(700);
        await picture(kind, `${kind}, just opened`, kind === "desktop" ? 0.6 : 0.75, width, height);
        if (song) {
            const count = await evaluate(BUTTONS);
            for (let i = 0; i <= count && !(await evaluate("__playing()")); i++) {
                const at = i < count ? await evaluate(`(() => { const el = __likely[${i}]; el.scrollIntoView({ block: "center" }); const b = el.getBoundingClientRect(); return b.width ? { x: el.matches("audio") ? b.left + 24 : b.left + b.width / 2, y: b.top + b.height / 2 } : null; })()`) : { x: width / 2, y: height / 2 };
                if (!at) continue;
                await press(at.x, at.y);
                for (let t = 0; t < 8 && !(await evaluate("__playing()")); t++) await wait(200);
            }
            await wait(1500);
            await picture(kind, `${kind}, after pressing play`, kind === "desktop" ? 0.6 : 0.75, width, height);
            const heard = await evaluate(`(async () => ({ playing: __playing(), decoded: __decoded, started: __started, media: await Promise.all(__all().map(async (el) => ({ playing: !el.paused && el.currentTime > 0, seconds: Number.isFinite(el.duration) ? el.duration : null, error: el.error?.message ?? null, sha256: el.currentSrc ? await __hash(el.currentSrc) : null }))) }))()`);
            const sounding = [...heard.media.filter((m) => m.playing), ...(heard.started ? heard.decoded : [])];
            if (!heard.playing) problems.push(`${kind}: nothing played after pressing what looks like the play button${heard.media.find((m) => m.error) ? ` (${heard.media.find((m) => m.error).error})` : ""}`);
            else if (!sounding.some((m) => m.sha256 === want)) problems.push(`${kind}: it plays a sound that is not ${song}`);
            seen[kind] = heard.playing ? { plays_the_right_song: sounding.some((m) => m.sha256 === want), seconds: sounding.map((m) => m.seconds ?? m.duration).find(Boolean) ?? null } : { plays: false };
        }
        const shape = await evaluate(`({ wider: document.documentElement.scrollWidth - document.documentElement.clientWidth, text: document.body.innerText.trim().slice(0, 4000), drawn: document.querySelectorAll("canvas, svg, img, video").length })`);
        if (shape.wider > 4) problems.push(`${kind}: the page is ${shape.wider} px wider than the screen`);
        if (!shape.text && !shape.drawn) problems.push(`${kind}: the page is blank`);
        seen[kind] = { ...seen[kind], text: shape.text };
    }
} catch (error) {
    problems.push(`the check itself stopped: ${error.message}`);
} finally {
    socket.close();
    await fetch(`http://127.0.0.1:${PORT}/json/close/${tab.id}`).catch(() => undefined);
}
for (const [said, times] of [...errors].slice(0, 5)) problems.push(`script error${times > 1 ? ` (${times} times)` : ""}: ${said}`);
if (missing.size) problems.push(`these files are needed and were not given: ${[...missing].join(", ")}`);
if (outside.size) problems.push(`it needs the internet: ${[...outside].slice(0, 5).join(", ")}`);
await new Promise((r) => process.stdout.write(JSON.stringify({ problems, seen, pictures: [...pictures.values()] }), r));
process.exit(0);
