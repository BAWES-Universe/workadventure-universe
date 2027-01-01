'use strict';
// One try of one app (apps contract, A10), in a thread the parent can end from outside. The device's own engine and painter,
// as a WebAssembly module (engine/build.sh), are given the app and a made-up person: still, tilting, spinning, shaking, knocking,
// tapping, dragging, and for an app that listens a note, a clap and a song. The module gets none of WASI's files, network or
// arguments. Plain JavaScript, so the thread needs no TypeScript loader.
const { workerData, parentPort } = require('worker_threads');
const fs = require('fs');
const path = require('path');

const SIZE = 466;
const MIDDLE = SIZE / 2;
/** What the person does in one picture, besides fingers and tilt (engine/try.c has the same). */
const SPIN = 1;
const SHAKE = 2;
const KNOCK = 4;
const NOTE = 8;
const CLAP = 16;
const SONG = 32;
const UNKNOWN = 64;
/** Where a finger taps: every place a thing to press (76 across) can be, within 215 of the middle. */
const PLACES = [81, 157, 233, 309, 385].flatMap((y) => [81, 157, 233, 309, 385].map((x) => [x, y]));

async function engine() {
    let memory;
    const view = () => new DataView(memory.buffer);
    // Everything refused, but: "no folder is open" (8), a clock that stands still, and writes that go nowhere
    const wasi = {};
    const module_ = await WebAssembly.compile(fs.readFileSync(path.join(__dirname, 'engine', 'brick_app.wasm')));
    for (const { name } of WebAssembly.Module.imports(module_)) wasi[name] = () => 52;
    wasi.fd_prestat_get = () => 8;
    wasi.clock_time_get = (id, precision, at) => (view().setBigUint64(at, 0n, true), 0);
    wasi.fd_write = (fd, iovs, count, written) => {
        let all = 0;
        for (let i = 0; i < count; i++) all += view().getUint32(iovs + 8 * i + 4, true);
        view().setUint32(written, all, true);
        return 0;
    };
    wasi.proc_exit = () => {
        throw new Error('the engine stopped');
    };
    const instance = await WebAssembly.instantiate(module_, { wasi_snapshot_preview1: wasi });
    memory = instance.exports.memory;
    instance.exports._initialize();
    return instance.exports;
}

const textAt = (memory, at) => {
    const bytes = new Uint8Array(memory.buffer, at);
    return Buffer.from(bytes.subarray(0, bytes.indexOf(0))).toString('utf8');
};

/** The made-up person, a picture at a time, about a second for each thing they do. */
function* person() {
    const still = { fingers: 0, x: 0, y: 0, tapped: 0, tiltX: 0, tiltY: 0, what: 0 };
    const idle = function* (frames, more = {}) {
        for (let i = 0; i < frames; i++) yield { ...still, ...more };
    };
    const tap = function* (x, y) {
        yield* idle(3, { fingers: 1, x, y });
        yield { ...still, tapped: 1, x, y };
        yield* idle(6);
    };
    // The time and the weather are not known at first
    yield* idle(15, { what: UNKNOWN });
    yield* idle(30);
    yield* tap(MIDDLE, MIDDLE);
    yield { ...still, picture: true };
    yield* idle(20);
    for (let i = 0; i < 60; i++) yield { ...still, tiltX: Math.sin(i / 10) * 0.7, tiltY: Math.cos(i / 14) * 0.7 };
    yield* idle(30, { what: SPIN });
    yield* idle(1, { what: SHAKE });
    yield* idle(29);
    yield* idle(1, { what: KNOCK });
    yield* idle(29);
    for (const [x, y] of PLACES) yield* tap(x, y);
    for (let i = 0; i < 30; i++) yield { ...still, fingers: 1, x: 80 + i * 10, y: MIDDLE };
    yield { ...still, tapped: 1, x: 370, y: MIDDLE };
    // Two fingers, which a device may never report: an app that does nothing with the second still passes
    for (let i = 0; i < 30; i++) yield { ...still, fingers: 2, x: 90 + i * 3, y: MIDDLE };
    yield { ...still, talks: true };
    yield* idle(30, { what: NOTE });
    yield* idle(1, { what: CLAP });
    yield* idle(29);
    yield* idle(30, { what: SONG });
    yield* idle(30);
}

/** What the painter left on the glass, as a picture for the chat: the round glass, clear around it. */
function picture(e) {
    const { createCanvas } = require('@napi-rs/canvas');
    const glass = new Uint16Array(e.memory.buffer, e.try_paint(), SIZE * SIZE);
    const square = createCanvas(SIZE, SIZE);
    const painted = square.getContext('2d');
    const image = painted.createImageData(SIZE, SIZE);
    glass.forEach((point, at) => {
        image.data[4 * at] = ((point >> 11) * 255) / 31;
        image.data[4 * at + 1] = (((point >> 5) & 63) * 255) / 63;
        image.data[4 * at + 2] = ((point & 31) * 255) / 31;
        image.data[4 * at + 3] = 255;
    });
    painted.putImageData(image, 0, 0);
    const canvas = createCanvas(SIZE, SIZE);
    const draw = canvas.getContext('2d');
    draw.beginPath();
    draw.arc(MIDDLE, MIDDLE, MIDDLE, 0, Math.PI * 2);
    draw.clip();
    draw.drawImage(square, 0, 0);
    return canvas.toBuffer('image/png');
}

async function run({ source, seed, mic }) {
    const e = await engine();
    const bytes = Buffer.from(source, 'utf8');
    new Uint8Array(e.memory.buffer).set(bytes, e.try_source());
    const failed = () => {
        const error = textAt(e.memory, e.try_error()).slice(0, 300);
        const line = /:(\d+):/.exec(error);
        return { ok: false, error: error.replace(/^.*?:\d+:\s*/, ''), line: line ? Number(line[1]) : 0 };
    };
    if (!e.try_open(bytes.length, seed, mic ? 1 : 0)) return failed();
    let shown;
    for (const now of person()) {
        if (now.talks) {
            if (!e.try_pause()) return failed();
            continue;
        }
        if (!e.try_step(1 / 30, now.fingers, now.x, now.y, now.tapped, now.tiltX, now.tiltY, now.what)) return failed();
        if (now.picture) shown = picture(e);
    }
    const notes = [];
    const dropped = e.try_dropped();
    const cut = textAt(e.memory, e.try_cut()).slice(0, 40);
    if (dropped) notes.push(`${dropped} drawn things were left out of a picture: draw fewer and larger things.`);
    if (e.try_reach() < 140) notes.push('Nothing is drawn outside the middle: the app has the whole round glass.');
    if (cut) notes.push(`Words are cut by the round edge: "${cut}".`);
    return { ok: true, engine: 2, notes, picture: shown };
}

run(workerData).then(
    (result) => parentPort.postMessage(result),
    // Not the app's fault (the module, the canvas): the parent says the try could not be made
    (error) => parentPort.postMessage({ broken: error instanceof Error ? error.name : 'unknown' })
);
