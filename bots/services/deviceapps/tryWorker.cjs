'use strict';
// One try of one app (apps contract, A10), in a thread the parent can end from outside. The device's own engine, as a WebAssembly
// module (engine/build.sh), is given the app and a made-up person: still, tilting, tapping and dragging. The module gets none of
// WASI's files, network or arguments. Plain JavaScript, so the thread needs no TypeScript loader.
const { workerData, parentPort } = require('worker_threads');
const fs = require('fs');
const path = require('path');

const SIZE = 466;
const MIDDLE = SIZE / 2;
/** Letter heights of engine 1's text sizes 1 to 4, in points of the glass. */
const LETTERS = { 1: 18, 2: 26, 3: 40, 4: 72 };
const KINDS = ['rect', 'pill', 'circle', 'ring', 'line', 'text', 'brick'];
/** The device's own Brick (its firmware's brick_art.h): 32 rows of 32, from row 9 down, orange, with its eyes at rest. */
const BRICK_SHADES = { a: '#753708', b: '#f29c5b', c: '#f5b17e', d: '#f0893c', e: '#ed7214' };
const BRICK_ROWS = [
    ['....aaaaaaaaaaaaaaaaaaaaaaaa....', 1],
    ['...abccccccccccccccccccccccba...', 1],
    ['...abbbbbbbbbbbbbbbbbbbbbbbba...', 7],
    ['...acccccccccccccccccccccccca...', 1],
    ['...abddddddddddddddddddddddea...', 8],
    ['...aeeeeeeeeeeeeeeeeeeeeeeeea...', 3],
    ['....aaaaaaaaaaaaaaaaaaaaaaaa....', 1],
];
const BRICK_EYE = ['o#', '##', '##', '##'];
const BRICK_EYES_AT = [10, 19];
const BRICK_EYES_ROW = 22;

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

function frameOf(e) {
    const at = e.try_frame();
    const view = new DataView(e.memory.buffer);
    const n = Math.min(view.getInt32(at + 4, true), 200);
    const items = [];
    for (let i = 0; i < n; i++) {
        const item = at + e.try_items_at() + i * e.try_item_size();
        const number = (offset) => view.getFloat32(item + offset, true);
        const kind = KINDS[view.getUint8(item)];
        items.push({
            kind,
            look: view.getUint8(item + 1),
            ...(kind === 'text' ? { words: textAt(e.memory, at + e.try_text_at() + view.getUint16(item + 2, true)) } : {}),
            x: number(4),
            y: number(8),
            w: number(12),
            h: number(16),
            extra: number(20),
            color: view.getUint32(item + 24, true),
        });
    }
    return { background: view.getUint32(at, true), dropped: view.getInt32(at + 12, true), items };
}

/** The corners of the box a drawn thing fills. */
function box(item) {
    const { kind, x, y, w, h, extra } = item;
    if (kind === 'circle' || kind === 'ring') return [x - w, y - w, x + w, y + w];
    if (kind === 'line') return [Math.min(x, w) - extra / 2, Math.min(y, h) - extra / 2, Math.max(x, w) + extra / 2, Math.max(y, h) + extra / 2];
    if (kind === 'brick') return [x - w / 2, y - w / 2, x + w / 2, y + w / 2];
    if (kind === 'text') {
        const height = LETTERS[item.look] || LETTERS[2];
        const half = ([...item.words].length * height * 0.55) / 2;
        return [x - half, y - height / 2, x + half, y + height / 2];
    }
    return [x, y, x + w, y + h];
}
const farthest = ([x0, y0, x1, y1]) => Math.hypot(Math.max(Math.abs(x0 - MIDDLE), Math.abs(x1 - MIDDLE)), Math.max(Math.abs(y0 - MIDDLE), Math.abs(y1 - MIDDLE)));

/** The made-up person, a picture at a time: where a finger is, whether a tap ended, and how the device is tilted. */
function* person() {
    const still = { touching: 0, tapped: 0, x: 0, y: 0, tiltX: 0, tiltY: 0 };
    const idle = function* (frames, more = {}) {
        for (let i = 0; i < frames; i++) yield { ...still, ...more };
    };
    const tap = function* (x, y) {
        yield* idle(3, { touching: 1, x, y });
        yield { ...still, tapped: 1, x, y };
        yield* idle(6);
    };
    // The time is not known at first
    yield* idle(15, { hour: -1 });
    yield* idle(30);
    yield* tap(MIDDLE, MIDDLE);
    yield { ...still, picture: true };
    yield* idle(20);
    for (let i = 0; i < 60; i++) yield { ...still, tiltX: Math.sin(i / 10), tiltY: Math.cos(i / 14) };
    for (const [x, y] of [[233, 90], [90, 233], [376, 233], [233, 376], [135, 135], [331, 135], [135, 331], [331, 331]]) yield* tap(x, y);
    for (let i = 0; i < 30; i++) yield { ...still, touching: 1, x: 80 + i * 10, y: 233 };
    yield { ...still, tapped: 1, x: 370, y: 233 };
    yield* idle(30);
}

/** The Brick at its own 32 by 32, scaled up without smoothing when it is drawn, so its pixels stay square. */
function brickTile(createCanvas) {
    const tile = createCanvas(32, 32);
    const draw = tile.getContext('2d');
    const cell = (x, y, colour) => {
        draw.fillStyle = colour;
        draw.fillRect(x, y, 1, 1);
    };
    let y = 9;
    for (const [row, times] of BRICK_ROWS) {
        for (let t = 0; t < times; t++, y++) [...row].forEach((shade, x) => BRICK_SHADES[shade] && cell(x, y, BRICK_SHADES[shade]));
    }
    for (const left of BRICK_EYES_AT) {
        BRICK_EYE.forEach((row, down) => [...row].forEach((mark, across) => cell(left + across, BRICK_EYES_ROW + down, mark === 'o' ? '#ffffff' : BRICK_SHADES.a)));
    }
    return tile;
}

/** What the screen shows, as a picture for the chat: near enough to the device to see a wrong result. */
function picture(frame) {
    const { createCanvas } = require('@napi-rs/canvas');
    const canvas = createCanvas(SIZE, SIZE);
    const draw = canvas.getContext('2d');
    const colour = (value) => `#${(value & 0xffffff).toString(16).padStart(6, '0')}`;
    draw.beginPath();
    draw.arc(MIDDLE, MIDDLE, MIDDLE, 0, Math.PI * 2);
    draw.clip();
    draw.fillStyle = colour(frame.background);
    draw.fillRect(0, 0, SIZE, SIZE);
    for (const item of frame.items) {
        const { kind, x, y, w, h, extra } = item;
        draw.fillStyle = draw.strokeStyle = colour(item.color);
        draw.beginPath();
        if (kind === 'rect') draw.fillRect(x, y, w, h);
        else if (kind === 'pill') {
            draw.roundRect(x, y, w, h, Math.max(0, Math.min(w, h) / 2));
            draw.fill();
        } else if (kind === 'circle' || kind === 'ring') {
            draw.arc(x, y, Math.max(0, w), 0, Math.PI * 2);
            if (kind === 'circle') draw.fill();
            else {
                draw.lineWidth = 3;
                draw.stroke();
            }
        } else if (kind === 'line') {
            draw.lineWidth = Math.max(1, extra);
            draw.lineCap = 'round';
            draw.moveTo(x, y);
            draw.lineTo(w, h);
            draw.stroke();
        } else if (kind === 'brick') {
            // Turned about the point the device turns it on, a little below its middle
            const pivot = y + w / 8;
            draw.save();
            draw.translate(x, pivot);
            draw.rotate(extra);
            draw.imageSmoothingEnabled = false;
            draw.drawImage(brickTile(createCanvas), -w / 2, y - w / 2 - pivot, w, w);
            draw.restore();
        } else if (kind === 'text') {
            draw.font = `bold ${LETTERS[item.look] || LETTERS[2]}px "DejaVu Sans", sans-serif`;
            draw.textAlign = 'center';
            draw.textBaseline = 'middle';
            draw.fillText(item.words, x, y);
        }
    }
    return canvas.toBuffer('image/png');
}

async function run({ source, seed }) {
    const e = await engine();
    const bytes = Buffer.from(source, 'utf8');
    new Uint8Array(e.memory.buffer).set(bytes, e.try_source());
    const failed = () => {
        const error = textAt(e.memory, e.try_error()).slice(0, 300);
        const line = /:(\d+):/.exec(error);
        return { ok: false, error: error.replace(/^.*?:\d+:\s*/, ''), line: line ? Number(line[1]) : 0 };
    };
    if (!e.try_open(bytes.length, seed)) return failed();
    let dropped = 0;
    let reach = 0;
    let cut = '';
    let shown;
    for (const now of person()) {
        if (!e.try_step(1 / 30, now.touching, now.tapped, now.x, now.y, now.tiltX, now.tiltY, now.hour ?? 10, now.hour === -1 ? -1 : 30)) return failed();
        const frame = frameOf(e);
        dropped = Math.max(dropped, frame.dropped);
        for (const item of frame.items) {
            const far = farthest(box(item));
            reach = Math.max(reach, far);
            if (item.kind === 'text' && far > MIDDLE + 4) cut = item.words.slice(0, 40);
        }
        if (now.picture) shown = picture(frame);
    }
    const notes = [];
    if (dropped) notes.push(`${dropped} drawn things were left out of a picture: draw fewer and larger things.`);
    if (reach < 140) notes.push('Nothing is drawn outside the middle: the app has the whole round glass.');
    if (cut) notes.push(`Words are cut by the round edge: "${cut}".`);
    return { ok: true, engine: 1, notes, picture: shown };
}

run(workerData).then(
    (result) => parentPort.postMessage(result),
    // Not the app's fault (the module, the canvas): the parent says the try could not be made
    (error) => parentPort.postMessage({ broken: error instanceof Error ? error.name : 'unknown' })
);
