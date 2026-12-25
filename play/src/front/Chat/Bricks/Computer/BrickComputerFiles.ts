/**
 * Browsing and downloading a Brick computer's own files (item 55, the mock of 11 Nov): what Orbit's answers hold, and how a download starts. Orbit
 * reads them from the computer's last saved copy, so nothing here turns a computer on. Hidden files are left out, and so are the sign-ins and keys
 * Orbit recognises.
 */
import { botApiService } from "../../../external-modules/bots/services/BotApiService";

export interface ComputerFolderRow {
    name: string;
    path: string;
    files: number;
    /** When the newest file in it changed, in milliseconds. */
    changedAt: number;
    /** The name of that newest file. */
    newest: string;
}

export interface ComputerFileRow {
    name: string;
    path: string;
    bytes: number;
    modifiedAt: number;
}

export interface ComputerFolder {
    folders: ComputerFolderRow[];
    files: ComputerFileRow[];
    nextCursor: string | null;
    /** When the copy these come from was saved, in milliseconds. */
    savedAt: number;
    /** The computer is working right now, so it may hold newer files than the copy. */
    working: boolean;
    /** There were more files than can be listed. */
    cut: boolean;
}

export type ComputerFolderAnswer =
    /** Nothing was saved from the computer yet. */
    | { state: "none" }
    /** Orbit is reading the saved copy: ask again. */
    | { state: "preparing" }
    /** There is no such folder (any more). */
    | { state: "gone" }
    | { state: "ready"; folder: ComputerFolder };

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const count = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
const time = (value: unknown): number => {
    const at = Date.parse(text(value));
    return Number.isNaN(at) ? 0 : at;
};
const rows = (value: unknown): Record<string, unknown>[] =>
    Array.isArray(value) ? value.filter((one): one is Record<string, unknown> => !!one && typeof one === "object") : [];

/** Orbit's answer for one folder. Throws when it is not one: a list that was not read is never shown as an empty folder. */
export function parseComputerFolder(value: unknown): ComputerFolderAnswer {
    const answer = (value ?? {}) as Record<string, unknown>;
    if (answer.state === "none" || answer.state === "preparing") return { state: answer.state };
    if (answer.state !== "ready" || !Array.isArray(answer.folders) || !Array.isArray(answer.files))
        throw new Error("Not a folder of files");
    return {
        state: "ready",
        folder: {
            folders: rows(answer.folders).flatMap((one) =>
                text(one.name) && text(one.path)
                    ? [
                          {
                              name: text(one.name),
                              path: text(one.path),
                              files: count(one.files),
                              changedAt: time(one.changedAt),
                              newest: text(one.newest),
                          },
                      ]
                    : []
            ),
            files: rows(answer.files).flatMap((one) =>
                text(one.name) && text(one.path)
                    ? [
                          {
                              name: text(one.name),
                              path: text(one.path),
                              bytes: count(one.bytes),
                              modifiedAt: time(one.modifiedAt),
                          },
                      ]
                    : []
            ),
            nextCursor: text(answer.nextCursor) || null,
            savedAt: time(answer.savedAt),
            working: answer.working === true,
            cut: answer.cut === true,
        },
    };
}

export async function loadComputerFolder(
    brickId: string,
    path: string,
    cursor: string | null = null
): Promise<ComputerFolderAnswer> {
    try {
        return parseComputerFolder(await botApiService.getBrickComputerFiles(brickId, path, cursor));
    } catch (error) {
        // Home not being there means the Brick is not theirs (any more): that is a failure, not a missing folder
        if (path !== "" && (error as { status?: number }).status === 404) return { state: "gone" };
        throw error;
    }
}

/** How often a copy that is still being read is asked for again. */
export const ASK_AGAIN_MS = 3000;
/** How many times, before it is given up on: ten minutes, as long as Orbit itself waits for one. */
const ASK_TIMES = 200;

const FRAME = "brick-computer-download";
/**
 * How long a download's frame stays: taking it away before Orbit answers cancels the download. So it outlasts the ticket's life (five minutes) and
 * then the longest Orbit waits for the saved copy before it answers (ten). A file already arriving goes on without it.
 */
export const FRAME_LIFE_MS = (5 + 10) * 60_000;
let frames = 0;

/** Whether a page came into the frame: Orbit's words for no, or the browser's for no answer. A file to save never comes into it. */
function answeredWithAPage(frame: HTMLIFrameElement): boolean {
    try {
        const inside = frame.contentWindow;
        return !!inside && inside.location.href !== "about:blank";
    } catch {
        // Another site's page cannot be read: it is one all the same
        return true;
    }
}

/**
 * Hands the ticket to the browser as a form, aimed at a hidden frame: the answer is a file to save, so the page stays where it is and the download
 * goes on after this screen is closed. `onFailed` is told when the answer is not a file. Each download has its own frame, so one never stops another.
 */
export function postDownload(url: string, ticket: string, onFailed: () => void): void {
    const frame = document.createElement("iframe");
    frame.name = `${FRAME}-${++frames}`;
    frame.hidden = true;
    function loaded() {
        if (!answeredWithAPage(frame)) return;
        frame.removeEventListener("load", loaded);
        frame.remove();
        onFailed();
    }
    frame.addEventListener("load", loaded);
    document.body.appendChild(frame);
    setTimeout(() => frame.remove(), FRAME_LIFE_MS);
    const form = document.createElement("form");
    form.method = "POST";
    form.action = url;
    form.target = frame.name;
    form.hidden = true;
    const field = document.createElement("input");
    field.type = "hidden";
    field.name = "ticket";
    field.value = ticket;
    form.appendChild(field);
    document.body.appendChild(form);
    form.submit();
    form.remove();
}

const later = (ms: number): Promise<void> =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });

/** Asks for the ticket until the saved copy is read, then hands it to the browser. */
async function askForDownload(
    brickId: string,
    kind: "file" | "folder",
    path: string,
    onFailed: () => void,
    times: number
): Promise<boolean> {
    const answer = (await botApiService.getBrickComputerFileTicket(brickId, kind, path)) as {
        state?: unknown;
        ticket?: unknown;
    } | null;
    if (answer?.state === "preparing" && times < ASK_TIMES) {
        await later(ASK_AGAIN_MS);
        return askForDownload(brickId, kind, path, onFailed, times + 1);
    }
    const url = botApiService.brickComputerDownloadUrl(brickId);
    if (answer?.state !== "ready" || typeof answer.ticket !== "string" || !url) return false;
    postDownload(url, answer.ticket, onFailed);
    return true;
}

/**
 * Downloads one file, or a folder as a zip ("" is the whole home folder). False when it could not be started; `onFailed` is told when it was asked
 * for and Orbit then gave no file.
 */
export async function downloadComputerFiles(
    brickId: string,
    kind: "file" | "folder",
    path: string,
    onFailed: () => void
): Promise<boolean> {
    try {
        return await askForDownload(brickId, kind, path, onFailed, 1);
    } catch (error) {
        console.error(error);
        return false;
    }
}
