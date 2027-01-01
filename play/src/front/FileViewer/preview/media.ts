import { waveformOf } from "../../Chat/VoiceNote/VoiceNote";
import { drawImage, imageOf, sheet, WIDTH, HEIGHT } from "./canvas";
import type { Preview } from "./preview";

// JPEG or PNG stored in an ID3 APIC, FLAC picture or MP4 cover atom.
function artwork(bytes: Uint8Array) {
    const end = Math.min(bytes.length, 5 * 1024 * 1024);
    for (let i = 0; i < end - 8; i++) {
        const png = bytes[i] === 137 && bytes[i + 1] === 80 && bytes[i + 2] === 78 && bytes[i + 3] === 71;
        const jpg = bytes[i] === 255 && bytes[i + 1] === 216 && bytes[i + 2] === 255;
        if (!jpg && !png) continue;
        for (let j = i + 8; j < end - 1; j++) {
            if (jpg && bytes[j] === 255 && bytes[j + 1] === 217)
                return new Blob([bytes.subarray(i, j + 2)], { type: "image/jpeg" });
            if (png && bytes[j] === 73 && bytes[j + 1] === 69 && bytes[j + 2] === 78 && bytes[j + 3] === 68)
                return new Blob([bytes.subarray(i, j + 8)], { type: "image/png" });
        }
        break;
    }
    return undefined;
}
/**
 * Decoding holds a whole track in memory as raw sound, by its length and not by the size of its file: a small file of
 * silence can be hours. A longer one than this shows its cover and its length, without the wave.
 */
export const MAX_WAVE_SECONDS = 10 * 60;

/** The length the file itself gives, read without decoding it. */
async function trackLength(file: Blob): Promise<number> {
    const el = document.createElement("audio");
    const url = URL.createObjectURL(file);
    try {
        el.preload = "metadata";
        await new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error("audio")), 4000);
            const end = (settle: () => void) => () => {
                clearTimeout(timeout);
                settle();
            };
            el.onloadedmetadata = end(resolve);
            el.onerror = end(() => reject(new Error("audio")));
            el.src = url;
        });
        return el.duration;
    } finally {
        el.onloadedmetadata = el.onerror = null;
        el.removeAttribute("src");
        el.load();
        URL.revokeObjectURL(url);
    }
}

function note(): string {
    const ctx = sheet("#251d38");
    ctx.fillStyle = "#e2d6ff";
    ctx.font = "160px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("♪", WIDTH / 2, HEIGHT / 2);
    return imageOf(ctx.canvas);
}

let decoder: OfflineAudioContext | undefined;
export async function audio(file: Blob, bytes: ArrayBuffer): Promise<Preview> {
    const length = await trackLength(file);
    const cover = artwork(new Uint8Array(bytes));
    const ctx = sheet("#251d38");
    ctx.fillStyle = "#e2d6ff";
    let album: string | undefined;
    if (cover) {
        const photo = sheet("#251d38");
        try {
            await drawImage(photo, cover);
            album = imageOf(photo.canvas);
            await drawImage(ctx, cover, 32, 114, 216, 216);
        } catch {
            album = undefined;
        }
    }
    // A recording that doesn't say how long it is counts as long
    if (!(length <= MAX_WAVE_SECONDS)) return { picture: album ?? note(), duration: length, cover: album };
    decoder ??= new OfflineAudioContext(1, 1, 22050);
    const track = await decoder.decodeAudioData(bytes);
    const samples = track.getChannelData(0);
    const peaks = new Array<number>(54).fill(0);
    for (let i = 0; i < samples.length; i++) {
        const bin = Math.floor((i * peaks.length) / samples.length);
        peaks[bin] = Math.max(peaks[bin], Math.abs(samples[i]));
    }
    const x = album ? 276 : 36;
    const step = (WIDTH - x - 32) / peaks.length;
    waveformOf(peaks, peaks.length).forEach((peak, i) =>
        ctx.fillRect(x + i * step, HEIGHT / 2 - peak * 84, step * 0.58, peak * 168)
    );
    return { picture: imageOf(ctx.canvas), duration: track.duration, cover: album };
}

function ready(video: HTMLVideoElement, event: "loadeddata" | "seeked") {
    return new Promise<void>((resolve, reject) => {
        const done = () => {
            clearTimeout(timeout);
            video.onloadeddata = video.onseeked = video.onerror = null;
        };
        const fail = () => {
            done();
            reject(new Error("video"));
        };
        const timeout = setTimeout(fail, 4000);
        video.onerror = fail;
        video[event === "loadeddata" ? "onloadeddata" : "onseeked"] = () => {
            done();
            resolve();
        };
    });
}

export async function video(file: File): Promise<Preview> {
    const el = document.createElement("video");
    const url = URL.createObjectURL(file);
    try {
        el.muted = true;
        el.playsInline = true;
        el.preload = "auto";
        el.src = url;
        await ready(el, "loadeddata");
        const duration = el.duration;
        const ctx = sheet("#111");
        for (const ratio of [0.08, 0.33, 0.64]) {
            if (Number.isFinite(duration) && duration > 0) {
                el.currentTime = duration * ratio;
                // eslint-disable-next-line no-await-in-loop
                await ready(el, "seeked");
            }
            const factor = Math.max(WIDTH / el.videoWidth, HEIGHT / el.videoHeight);
            const w = el.videoWidth * factor,
                h = el.videoHeight * factor;
            ctx.drawImage(el, (WIDTH - w) / 2, (HEIGHT - h) / 2, w, h);
            const pixels = ctx.getImageData(0, 0, WIDTH, HEIGHT).data;
            let visible = 0;
            for (let i = 0; i < pixels.length; i += 60) {
                if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > 35) visible++;
            }
            if (visible > (pixels.length / 60) * 0.01) break;
        }
        return { picture: imageOf(ctx.canvas), duration };
    } finally {
        el.removeAttribute("src");
        el.load();
        URL.revokeObjectURL(url);
    }
}
