import { extensionOf, fileKindOf } from "../fileKinds";

export const MAX_THUMB = 100_000;
export type Reason = "empty" | "password" | "unknown" | "damaged" | "large" | "missing" | "heic";
export interface Preview {
    picture?: string;
    cover?: string;
    extracted?: boolean;
    duration?: number;
    count?: number;
    unit?: "page" | "slide" | "sheet" | "file";
    reason?: Reason;
}
export type Conversion = (file: File) => Promise<Blob | undefined>;

export function byteLimit(
    saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
) {
    return (saveData ? 6 : 20) * 1024 * 1024;
}

export function reasonLabel(reason: Reason, locale: string) {
    return {
        empty: ["Empty file", "ملف فارغ"],
        password: ["Needs its password", "يحتاج إلى كلمة المرور"],
        unknown: ["No preview for this kind", "لا تتوفر معاينة لهذا النوع"],
        damaged: ["Can't read this file", "تعذّرت قراءة هذا الملف"],
        large: ["Tap to load", "اضغط للتحميل"],
        missing: ["Saved without a preview", "حُفظ من دون معاينة"],
        heic: ["HEIC photo", "صورة HEIC"],
    }[reason][locale.startsWith("ar") ? 1 : 0];
}

export function detailsOf(name: string, preview: Preview | undefined, locale: string) {
    const ar = locale.startsWith("ar");
    const ext = extensionOf(name);
    const kind = fileKindOf(name);
    const kinds: Record<string, string[]> = {
        image: ["Picture", "صورة"],
        text: ["Text", "نص"],
        code: ["Code", "شفرة"],
        markdown: ["Markdown", "ملاحظات"],
        audio: ["Audio", "صوت"],
        video: ["Video", "فيديو"],
        word: ["Document", "مستند"],
        oldword: ["Document", "مستند"],
        slides: ["Presentation", "عرض تقديمي"],
        excel: ["Spreadsheet", "جدول بيانات"],
        model: ["3D model", "مجسم ثلاثي الأبعاد"],
        font: ["Font", "خط"],
        html: ["Web page", "صفحة ويب"],
    };
    const key = /^(mp4|webm|mov|m4v)$/.test(ext)
        ? "video"
        : /^(stl|glb|obj)$/.test(ext)
        ? "model"
        : /^(otf|ttf|woff2?)$/.test(ext)
        ? "font"
        : /^(html?|xhtml)$/.test(ext)
        ? "html"
        : kind ?? "";
    const type = kinds[key]?.[ar ? 1 : 0] ?? (ext.toUpperCase().slice(0, 10) || (ar ? "ملف" : "File"));
    const { count, unit, duration } = preview ?? {};
    if (duration && Number.isFinite(duration))
        return type + " · " + Math.floor(duration / 60) + ":" + String(Math.floor(duration % 60)).padStart(2, "0");
    if (!unit || !count) return type;
    const label = ar
        ? { page: "صفحة", slide: "شريحة", sheet: "ورقة", file: "ملف" }[unit]
        : unit + (count === 1 ? "" : "s");
    return type + " · " + count + " " + label;
}

export function allowedFile(href: string, uploader: string | undefined, here: string): boolean {
    try {
        const url = new URL(href, here);
        if (url.protocol === "blob:") return url.origin === new URL(here).origin;
        return !!uploader && /^https?:$/.test(url.protocol) && url.origin === new URL(uploader, here).origin;
    } catch {
        return false;
    }
}

export async function cappedBlob(response: Response, limit: number): Promise<Blob | undefined> {
    if (!response.ok || Number(response.headers.get("Content-Length")) > limit) {
        await response.body?.cancel();
        return undefined;
    }
    if (!response.body) {
        const blob = await response.blob();
        return blob.size <= limit ? blob : undefined;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        // eslint-disable-next-line no-await-in-loop
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
            // eslint-disable-next-line no-await-in-loop
            await reader.cancel();
            return undefined;
        }
        chunks.push(value);
    }
    return new Blob(chunks, { type: response.headers.get("content-type") ?? "" });
}

let scrolled = -Infinity;
function moved() {
    scrolled = performance.now();
}
// eslint-disable-next-line listeners/no-missing-remove-event-listener -- One for the whole page, as long as the page
if (typeof document !== "undefined") document.addEventListener("scroll", moved, { capture: true, passive: true });

/**
 * Drawing a page holds the screen for a moment, so a list that is moving is left to move first. A second at most: a chat also
 * scrolls by itself while a Brick writes.
 */
export async function untilStill(wanted: () => boolean): Promise<void> {
    const latest = performance.now() + 1000;
    for (;;) {
        const now = performance.now();
        const wait = Math.min(scrolled + 150, latest) - now;
        if (wait <= 0 || !wanted()) return;
        // eslint-disable-next-line no-await-in-loop, no-promise-executor-return -- One look at a time
        await new Promise((resolve) => setTimeout(resolve, wait));
    }
}

let turn: Promise<unknown> = Promise.resolve();
const session = new Map<string, Promise<Preview>>();
export function forgetPreviews() {
    session.clear();
}

/** Sender work has the same budget as a visible card. No decoded documents or 3D scenes stay in this cache. */
export function queuePreview(
    key: string | undefined,
    visible: () => boolean,
    run: () => Promise<Preview>
): Promise<Preview> {
    const existing = key && session.get(key);
    if (existing) {
        // The first tile owns its fetch. If it leaves, a visible row can take its turn with its own controller.
        return existing.then((preview) =>
            !preview.picture && !preview.reason && visible() ? queuePreview(key, visible, run) : preview
        );
    }
    const task = turn.then(async (): Promise<Preview> => {
        if (!visible()) return {};
        try {
            return await run();
        } catch {
            return visible() ? { reason: "damaged" } : {};
        }
    });
    turn = task;
    if (key) {
        session.set(key, task);
        if (session.size > 120) session.delete(session.keys().next().value as string);
        void task.then((result) => {
            if (!result.picture && session.get(key) === task) session.delete(key);
        });
    }
    return task;
}

export async function convertFile(file: File, target: { driveId: string } | { sending: true }, signal: AbortSignal) {
    const { botApiService } = await import("../../external-modules/bots/services/BotApiService");
    const body = new FormData();
    body.set("file", file);
    body.set("encrypted", "false");
    if ("driveId" in target) body.set("driveId", target.driveId);
    else body.set("sending", "true");
    const answer = await botApiService.filePreview(body, signal);
    if (!answer.ok || answer.status === 204) return undefined;
    return cappedBlob(answer, MAX_THUMB);
}
