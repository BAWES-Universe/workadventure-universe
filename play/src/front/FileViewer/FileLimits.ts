import { writable, type Readable } from "svelte/store";

/** Public Orbit file settings. No session, chat identifier or filename goes with this read. */
export const MB = 1024 * 1024;
export const DEFAULT_FILE_LIMITS = {
    personFileMb: 20,
    brickFileMb: 10,
    filesPerSend: 10,
    forwardChats: 5,
    forwardNoteChars: 1000,
    forwardFiles: 10,
    broadcastAudioMb: 10,
    textPreviewMb: 1,
    previewMb: 100,
    codeChars: 300_000,
    codeLines: 10_000,
    tableRows: 1000,
    tableColumns: 100,
    wordMb: 30,
    sheetMb: 30,
    cellChars: 1024,
    waveformMb: 10,
};

type Limits = typeof DEFAULT_FILE_LIMITS;
type Key = keyof Limits;

// Synapse's upload ceiling, the existing viewer allocation limit, and the existing decoder,
// grouped-send and DOM ceilings. ZIP expansion, parser work and sandbox guards stay independent.
const ceilings: Limits = {
    ...DEFAULT_FILE_LIMITS,
    personFileMb: 50,
    brickFileMb: 50,
    textPreviewMb: DEFAULT_FILE_LIMITS.previewMb,
    wordMb: DEFAULT_FILE_LIMITS.previewMb,
    sheetMb: DEFAULT_FILE_LIMITS.previewMb,
};
const BRICK_READ_MB = 25;
export function parseFileLimits(raw: unknown, previous: Limits = DEFAULT_FILE_LIMITS): Limits {
    const values = (raw as { values?: Record<string, unknown> } | undefined)?.values;
    const parsed = { ...DEFAULT_FILE_LIMITS };
    for (const key of Object.keys(parsed) as Key[]) {
        const value = values?.[key];
        parsed[key] = Math.min(previous[key], parsed[key]);
        if (typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= ceilings[key])
            parsed[key] = value;
    }
    // A Brick cannot open more than it reads (bots FileLimits brickReadMb).
    parsed.brickFileMb = Math.min(parsed.brickFileMb, BRICK_READ_MB);
    return parsed;
}

const limits = { ...DEFAULT_FILE_LIMITS };
export const fileLimits: Readonly<Limits> = limits;
const active = writable<Readonly<Limits>>(limits, () => {
    function returned() {
        void refreshFileLimits();
    }
    window.addEventListener("focus", returned);
    return () => window.removeEventListener("focus", returned);
});
export const currentFileLimits: Readable<Readonly<Limits>> = { subscribe: active.subscribe };
function apply(next: Limits) {
    Object.assign(limits, next);
    active.set(limits);
}
// Same short Orbit availability deadline as BotApiService.ACCESS_CHECK_TIMEOUT_MS.
const WAIT_MS = 3000;
let reading: Promise<void> | undefined;
let askedAt = 0;
const FRESH_MS = 10_000;
const admin = () => (typeof window === "undefined" ? undefined : window.env?.ADMIN_URL);

async function read(url: string) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), WAIT_MS);
    try {
        const endpoint = new URL("/api/file-limits", new URL(url, window.location.href));
        const response = await fetch(endpoint.href, {
            cache: "no-store",
            credentials: "omit",
            referrerPolicy: "no-referrer",
            signal: controller.signal,
        });
        if (response.ok) {
            const data: unknown = await response.json();
            if (data && typeof data === "object" && "values" in data && data.values) {
                apply(parseFileLimits(data, limits));
                return;
            }
        }
    } catch {
        // Never include the request or the service's error in diagnostics.
    } finally {
        clearTimeout(timeout);
    }
    console.warn("CHAT_FILE_LIMITS_UNAVAILABLE");
    apply(parseFileLimits(undefined, limits));
}

/** Read on startup and on returning from Settings. */
export function refreshFileLimits(url = admin()): Promise<void> {
    if (!url) {
        apply(DEFAULT_FILE_LIMITS);
        return Promise.resolve();
    }
    askedAt = Date.now();
    return (reading ??= read(url).finally(() => {
        reading = undefined;
    }));
}
/**
 * For a selection, send or preview: it never waits on Orbit. It goes on with the values held, and values
 * older than 10 s are read again behind it (the uploader does the same).
 */
export function freshenFileLimits(): void {
    if (Date.now() - askedAt >= FRESH_MS) void refreshFileLimits();
}
if (admin()) void refreshFileLimits();

export function sendLimit(brick: boolean, transport?: number) {
    const selected = (brick ? limits.brickFileMb : limits.personFileMb) * MB;
    const bytes =
        transport !== undefined && Number.isSafeInteger(transport) && transport > 0
            ? Math.min(selected, transport)
            : selected;
    return { bytes, count: limits.filesPerSend };
}

/** A missing media configuration must not make signing in or a file selection wait indefinitely. */
export async function mediaCeiling(load: () => Promise<{ "m.upload.size"?: number }>): Promise<number | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const fallback = new Promise<undefined>((resolve) => {
            timer = setTimeout(() => resolve(undefined), WAIT_MS);
        });
        const config = await Promise.race([load(), fallback]);
        return config?.["m.upload.size"];
    } catch {
        return undefined;
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}
