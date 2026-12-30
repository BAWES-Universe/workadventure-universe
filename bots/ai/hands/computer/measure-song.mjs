// Runs on the computer: decodes one song and measures it. Says for every value whether the measurement settles it.
// Nothing here knows any particular song. Usage: node measure-song.mjs <song> ; prints JSON
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const RATE = 22050;
const HOP = 256;
const FPS = RATE / HOP;

function decode(path) {
    return new Promise((resolve, reject) => {
        const parts = [];
        let said = "";
        const run = spawn("ffmpeg", ["-v", "error", "-i", path, "-map", "0:a:0", "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"]);
        run.stdout.on("data", (d) => parts.push(d));
        run.stderr.on("data", (d) => (said += d));
        run.on("error", reject);
        run.on("close", (code) => {
            const all = Buffer.concat(parts);
            if (code !== 0 && all.length === 0) return reject(new Error(said.trim() || "not a sound file"));
            resolve(new Float32Array(all.buffer.slice(all.byteOffset, all.byteOffset + (all.length & ~3))));
        });
    });
}

/** Sizes of the frequencies in one window (a plain radix-2 transform, tables made once). */
function transform(size) {
    const cos = new Float64Array(size / 2);
    const sin = new Float64Array(size / 2);
    const window = new Float64Array(size);
    const order = new Uint32Array(size);
    const bits = Math.log2(size);
    for (let i = 0; i < size; i++) {
        if (i < size / 2) [cos[i], sin[i]] = [Math.cos((2 * Math.PI * i) / size), -Math.sin((2 * Math.PI * i) / size)];
        window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
        let r = 0;
        for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
        order[i] = r;
    }
    const re = new Float64Array(size);
    const im = new Float64Array(size);
    return (sound, at, out) => {
        for (let i = 0; i < size; i++) {
            re[order[i]] = (sound[at + i] ?? 0) * window[i];
            im[order[i]] = 0;
        }
        for (let half = 1; half < size; half *= 2) {
            const step = size / (2 * half);
            for (let start = 0; start < size; start += 2 * half) {
                for (let k = 0; k < half; k++) {
                    const [a, b] = [start + k, start + k + half];
                    const x = re[b] * cos[k * step] - im[b] * sin[k * step];
                    const y = re[b] * sin[k * step] + im[b] * cos[k * step];
                    re[b] = re[a] - x;
                    im[b] = im[a] - y;
                    re[a] += x;
                    im[a] += y;
                }
            }
        }
        for (let i = 0; i < size / 2; i++) out[i] = Math.hypot(re[i], im[i]) / (size / 4);
    };
}

const mean = (list) => list.reduce((a, b) => a + b, 0) / Math.max(1, list.length);
const round = (x, n = 2) => Number(x.toFixed(n));
const db = (x) => 20 * Math.log10(x + 1e-6);

const EDGES = [30, 120, 250, 500, 1000, 2000, 4000, 7000, 11000];
const BANDS = EDGES.length - 1;

/** For every hop: the level of each band, and how much each band jumped up (the onsets). */
function listen(sound) {
    const size = 1024;
    const spectrum = transform(size);
    const bins = new Float64Array(size / 2);
    const frames = Math.max(1, Math.floor(sound.length / HOP));
    const level = Array.from({ length: BANDS }, () => new Float32Array(frames));
    const jump = Array.from({ length: BANDS }, () => new Float32Array(frames));
    for (let f = 0; f < frames; f++) {
        spectrum(sound, f * HOP - size / 2, bins);
        for (let b = 0; b < BANDS; b++) {
            const from = Math.max(1, Math.round((EDGES[b] * size) / RATE));
            const to = Math.max(from + 1, Math.min(size / 2, Math.round((EDGES[b + 1] * size) / RATE)));
            let sum = 0;
            for (let i = from; i < to; i++) sum += bins[i] * bins[i];
            level[b][f] = Math.sqrt(sum);
            // A jump counts by how loud it gets in steps the ear hears, against two hops before
            const compress = (x) => Math.log1p(300 * x);
            if (f > 1) jump[b][f] = Math.max(0, compress(level[b][f]) - compress(level[b][f - 2]));
        }
    }
    return { frames, level, jump };
}

/** Beats per minute of one stretch. Every tempo is scored by how well the onsets repeat at one and two beats and at a bar. */
function tempo(heard, from, to) {
    const n = to - from;
    if (n < 6 * FPS) return null;
    const groups = [[0], [1, 2, 3], [4, 5, 6, 7]].map((bands) => {
        const env = new Float64Array(n);
        for (const b of bands) for (let i = 0; i < n; i++) env[i] += heard.jump[b][from + i];
        const m = env.reduce((a, x) => a + x, 0) / n;
        for (let i = 0; i < n; i++) env[i] -= m;
        return env;
    });
    const all = new Float64Array(n);
    for (const env of groups) for (let i = 0; i < n; i++) all[i] += env[i];
    const longest = Math.min(n - 1, Math.ceil(FPS * 60 / 45 * 4.1));
    const repeat = (env) => {
        const r = new Float64Array(longest + 1);
        for (let lag = 0; lag <= longest; lag++) {
            let sum = 0;
            for (let i = lag; i < n; i++) sum += env[i] * env[i - lag];
            r[lag] = sum / (n - lag);
        }
        return r.map((x) => (r[0] > 1e-9 ? x / r[0] : 0));
    };
    const total = repeat(all);
    const at = (r, lag) => {
        const i = Math.floor(lag);
        return i + 1 > longest ? 0 : r[i] + (r[i + 1] - r[i]) * (lag - i);
    };
    // The best nearby value: a beat is never on one exact hop
    const near = (r, lag) => Math.max(at(r, lag - 0.6), at(r, lag), at(r, lag + 0.6));
    const score = (bpm) => {
        const beat = (60 / bpm) * FPS;
        const again = (beats) => near(total, beats * beat);
        // A bar has three or four beats: the music comes back after it
        const sum = 0.3 * again(1) + 0.3 * again(2) + 0.4 * Math.max(again(3), again(4));
        // Real beats are nearly always split in two, and hardly ever in eight
        return sum * (again(1 / 2) > 0.1 ? 1 : 0.75) * (again(1 / 8) > 0.1 ? 0.75 : 1);
    };
    // People tap near two beats a second; far from it a tempo needs stronger evidence
    const taste = (bpm) => Math.exp(-0.5 * (Math.log2(bpm / 122) / 0.75) ** 2);
    const tried = [];
    for (let bpm = 50; bpm <= 210; bpm += 0.5) tried.push({ bpm, raw: score(bpm), scored: score(bpm) * taste(bpm) });
    const peaks = tried.filter((t, i) => t.scored > 0 && t.scored >= (tried[i - 1]?.scored ?? 0) && t.scored > (tried[i + 1]?.scored ?? 0)).sort((a, b) => b.scored - a.scored);
    if (peaks.length === 0) return null;
    // Fine value: how strongly the onsets line up with one steady pulse over the whole stretch
    const fine = (bpm) => {
        let best = { bpm, power: 0 };
        const span = Math.max(0.05, 30 / (n / FPS));
        for (let b = bpm - 2.5; b <= bpm + 2.5; b += Math.min(0.05, span / 8)) {
            let power = 0;
            for (const h of [1, 2, 4]) {
                let [x, y] = [0, 0];
                const w = (2 * Math.PI * b * h) / 60 / FPS;
                for (let i = 0; i < n; i++) {
                    x += all[i] * Math.cos(w * i);
                    y += all[i] * Math.sin(w * i);
                }
                power += Math.hypot(x, y);
            }
            if (power > best.power) best = { bpm: b, power };
        }
        return best.bpm;
    };
    const best = peaks[0];
    // Rivals: other counts of the same music (half, double, and three against two), told apart by their own evidence
    const rivals = peaks.slice(1).filter((p) => Math.abs(p.bpm / best.bpm - 1) > 0.06).map((p) => ({ bpm: p.bpm, part: p.scored / best.scored }));
    return { bpm: fine(best.bpm), strength: best.raw, rivals: rivals.slice(0, 4), scoreOf: (bpm) => Math.max(...[-1, -0.5, 0, 0.5, 1].map((d) => score(bpm + d) * taste(bpm + d))) / best.scored, fine };
}

/** Where the music changes: levels and onsets of every band, a stretch before against a stretch after. */
function changes(heard) {
    const cell = Math.round(FPS / 10); // about a tenth of a second
    const cells = Math.floor(heard.frames / cell);
    const rows = [];
    for (let b = 0; b < BANDS; b++) {
        for (const kind of ["level", "jump"]) {
            const row = new Float64Array(cells);
            for (let c = 0; c < cells; c++) {
                let sum = 0;
                for (let i = 0; i < cell; i++) sum += heard[kind][b][c * cell + i] ** (kind === "level" ? 2 : 1);
                row[c] = sum / cell;
            }
            rows.push({ kind, row });
        }
    }
    // A band is held against its own loudest moment: what is far below that is not heard as a change
    const peak = rows.map((r) => Math.max(...r.row, 1e-9));
    const most = Math.max(...rows.filter((r) => r.kind === "jump").map((r) => mean([...r.row])));
    const sums = rows.map(({ row }) => {
        const s = new Float64Array(cells + 1);
        for (let c = 0; c < cells; c++) s[c + 1] = s[c] + row[c];
        return s;
    });
    const part = (s, a, z) => (s[Math.min(cells, z)] - s[Math.max(0, a)]) / Math.max(1, Math.min(cells, z) - Math.max(0, a));
    const differ = (c, wide) => {
        let sum = 0;
        sums.forEach((s, i) => {
            const [x, y] = [part(s, c - wide, c), part(s, c, c + wide)];
            if (rows[i].kind === "level") sum += Math.min(20, Math.abs(10 * Math.log10((x / peak[i] + 0.01) / (y / peak[i] + 0.01)))) / 10;
            else sum += (Math.abs(x - y) / (most + 1e-9)) * 1.5;
        });
        return sum / rows.length;
    };
    const per = cells / (heard.frames / FPS);
    const wide = Math.round(7 * per);
    const novel = Array.from({ length: cells }, (_, c) => (c < 3 * per || c > cells - 3 * per ? 0 : differ(c, wide)));
    const usual = [...novel].sort((a, b) => a - b)[Math.floor(cells / 2)];
    const floor = Math.max(0.16, usual * 1.6);
    const found = [];
    for (const c of [...novel.keys()].sort((a, b) => novel[b] - novel[a])) {
        if (novel[c] < floor) break;
        if (found.every((f) => Math.abs(f - c) > 7 * per)) found.push(c);
    }
    return found.map((c) => {
        // The sharpest point close by
        let best = c;
        for (let x = c - Math.round(2 * per); x <= c + Math.round(2 * per); x++) if (x > 0 && x < cells && differ(x, Math.round(4 * per)) > differ(best, Math.round(4 * per))) best = x;
        return best / per;
    }).sort((a, b) => a - b);
}

const NOTES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
function key(sound) {
    const size = 8192;
    const spectrum = transform(size);
    const bins = new Float64Array(size / 2);
    const notes = new Float64Array(12);
    for (let at = 0; at + size < sound.length; at += size) {
        spectrum(sound, at, bins);
        const here = new Float64Array(12);
        for (let i = Math.ceil((55 * size) / RATE); i < (2000 * size) / RATE; i++) {
            if (bins[i] < bins[i - 1] || bins[i] < bins[i + 1]) continue;
            here[(((Math.round(69 + 12 * Math.log2((i * RATE) / size / 440)) % 12) + 12) % 12)] += bins[i];
        }
        const top = Math.max(...here, 1e-9);
        here.forEach((x, i) => (notes[i] += x / top));
    }
    const like = (shape, shift) => {
        const a = shape.map((x) => x - mean(shape));
        const seen = shape.map((_, i) => notes[(i + shift) % 12]);
        const b = seen.map((x) => x - mean(seen));
        return a.reduce((s, x, i) => s + x * b[i], 0) / (Math.hypot(...a) * Math.hypot(...b) + 1e-9);
    };
    const all = NOTES.flatMap((name, i) => [{ key: `${name} major`, fit: like(MAJOR, i) }, { key: `${name} minor`, fit: like(MINOR, i) }]).sort((a, b) => b.fit - a.fit);
    return { best: all[0], next: all[1], sure: all[0].fit > 0.7 && all[0].fit - all[1].fit > 0.12 };
}

const path = process.argv[2];
const sound = await decode(path);
if (sound.length < RATE) throw new Error("shorter than a second: nothing to measure");
const seconds = sound.length / RATE;
const heard = listen(sound);
let edges = [0, ...changes(heard), seconds];
if (edges.length > 2 && edges[1] < 3) edges.splice(1, 1);
let parts = edges.slice(1).map((end, i) => ({ start: edges[i], end, beat: tempo(heard, Math.floor(edges[i] * FPS), Math.floor(end * FPS)) }));

// Neighbouring parts on the same pulse are counted the same way: the count that fits all of them best
const same = (a, b) => [1, 2, 0.5].some((r) => Math.abs(a / (b * r) - 1) < 0.025);
const runs = [];
for (const part of parts) {
    const last = runs.at(-1);
    if (last && (!part.beat || !last.bpm || same(part.beat.bpm, last.bpm))) {
        last.parts.push(part);
        last.bpm ??= part.beat?.bpm;
    } else runs.push({ parts: [part], bpm: part.beat?.bpm });
}
for (const run of runs) {
    const beats = run.parts.filter((p) => p.beat);
    if (beats.length === 0) continue;
    const base = run.bpm;
    const count = (bpm) => beats.reduce((sum, p) => sum + Math.max(0, p.beat.scoreOf(bpm)) * p.beat.strength * (p.end - p.start), 0);
    const counts = [base, base * 2, base / 2, base * 1.5, base / 1.5, base * 4 / 3, base * 0.75].filter((b) => b >= 50 && b <= 210).map((bpm) => ({ bpm, fit: count(bpm) })).sort((a, b) => b.fit - a.fit);
    const longest = beats.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a));
    run.bpm = longest.beat.fine(counts[0].bpm);
    run.strength = beats.reduce((s, p) => s + p.beat.strength * (p.end - p.start), 0) / beats.reduce((s, p) => s + p.end - p.start, 0);
    // Half and double are the usual mistake, so they must be well behind before one count is called sure
    run.other = counts.slice(1).map((c) => ({ bpm: c.bpm, part: c.fit / counts[0].fit })).filter((c) => c.part > ([2, 0.5].some((r) => Math.abs(c.bpm / counts[0].bpm / r - 1) < 0.01) ? 0.7 : 0.9));
}
const say = (run) => {
    if (!run.bpm || run.strength < 0.12) return { bpm: null, sure: false, note: "no steady beat could be measured" };
    const bpm = round(run.bpm, 1);
    if (run.other.length > 0) return { bpm, sure: false, note: `could also be counted as ${run.other.map((o) => round(o.bpm, 1)).join(" or ")}` };
    return { bpm, sure: true };
};
const length = (from, to) => ({ from, to });
const sections = runs.flatMap((run) => run.parts.map((part) => {
    const [a, z] = [Math.floor(part.start * FPS), Math.max(Math.floor(part.start * FPS) + 1, Math.floor(part.end * FPS))];
    const power = (bands) => round(db(Math.sqrt(mean(bands.map((b) => mean([...heard.level[b].subarray(a, z)].map((x) => x * x)))))), 1);
    const hits = (bands) => round(mean(bands.map((b) => mean([...heard.jump[b].subarray(a, z)]))) * 100, 1);
    return { ...length(round(part.start, 1), round(part.end, 1)), tempo: say(run), level_db: { low: power([0, 1]), middle: power([2, 3, 4]), high: power([5, 6, 7]) }, hits: { low: hits([0]), middle: hits([1, 2, 3]), high: hits([4, 5, 6, 7]) } };
}));
const k = key(sound);
console.log(JSON.stringify({
    sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
    seconds: round(seconds, 1),
    sections,
    tempo_changes: runs.slice(1).filter((r) => r.bpm).map((r) => ({ at: round(r.parts[0].start, 1), to: say(r) })),
    key: k.sure ? { key: k.best.key, sure: true } : { sure: false, note: `could be ${k.best.key} or ${k.next.key}` },
}));
