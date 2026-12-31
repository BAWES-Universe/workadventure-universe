import { writable, type Readable } from "svelte/store";
import { UPLOADER_URL } from "../../Enum/EnvironmentVariable";
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import { fetchStoredFile, storedFileLink } from "../../FileViewer/storedFile";
import { fileSize } from "./fileSize";

export { fileSize };

/**
 * A Brick's files in one place for its owner (game #2003): what it made for them, what they sent it, and what is on
 * its computer once it has one. The page can look and download. The one change it allows is deleting a file the person
 * sent. A download follows the file's real audience: the link is the file's own lasting link, handed to the owner of the
 * Brick and nobody else, and looking never makes a file more open than it was.
 */

export type FileAudience = "you" | "chat";
export type FileStore = { bucket: string; fileId: string } | { url: string };

export interface BrickFile {
    id: string;
    name: string;
    kind: string;
    sizeBytes: number | null;
    /** When it came, in milliseconds. */
    at: number;
    /** Only the Brick and the person ("you"), or in a nearby chat with other people there ("chat"). */
    audience: FileAudience;
    store: FileStore;
    fromEncryptedChat?: boolean;
}

/** What is on the Brick's computer, from Orbit's last reading (never from waking it). Null until a Brick has one. */
export interface BrickComputerFiles {
    state: "on" | "resting" | "off";
    files: number;
    bytes: number;
    /** When the last copy was saved, in milliseconds. */
    savedAt: number | null;
}

export type FileSection = "made" | "sent";

/** Whether the chat took a file its computer made: "waiting" while it is still being sent, "not_delivered" once the chat did not (and will not) take it. */
export type ResultDelivery = "delivered" | "waiting" | "not_delivered";

/** A file the Brick's computer made for the person: theirs in Files whether or not the chat took it. */
export interface BrickResult {
    id: string;
    name: string;
    sizeBytes: number;
    /** The job it came from. */
    job: string;
    /** When it was made, in milliseconds. */
    at: number;
    delivery: ResultDelivery;
    /** Which Brick made it, when the list is not one Brick's own Files: "A deleted Brick" for one that is gone. */
    brick?: string;
}

export interface BrickFiles {
    /**
     * `files` are the ones loaded so far, newest first. `total` counts every file it made and every artifact it made,
     * `fileTotal` only the files (the ones found, while a search is shown). `nextCursor` asks for the older ones: null
     * when `files` has them all.
     */
    made: { files: BrickFile[]; total: number; artifacts: number; fileTotal: number; nextCursor: string | null };
    /** What its computer made, newest first. */
    results: BrickResult[];
    sent: { files: BrickFile[]; total: number; nextCursor: string | null };
    computer: BrickComputerFiles | null;
    /** Every file made and sent, and their size, whatever is loaded or searched for. */
    count: number;
    bytes: number;
}

/** One page of one list, as Orbit answers it. */
export interface BrickFilesPage {
    files: BrickFile[];
    total: number;
    nextCursor: string | null;
    /** Entries in the page that were not whole and are left out of `files`. */
    unreadable: number;
}

const EMPTY: BrickFiles = {
    made: { files: [], total: 0, artifacts: 0, fileTotal: 0, nextCursor: null },
    results: [],
    sent: { files: [], total: 0, nextCursor: null },
    computer: null,
    count: 0,
    bytes: 0,
};

const num = (value: unknown, fallback = 0): number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
const time = (value: unknown): number | null => {
    const at = typeof value === "string" ? Date.parse(value) : NaN;
    return Number.isNaN(at) ? null : at;
};

function parseFile(value: unknown): BrickFile | null {
    const one = (value ?? {}) as Record<string, unknown>;
    const store = (one.store ?? {}) as Record<string, unknown>;
    const placed: FileStore | null =
        typeof store.bucket === "string" && typeof store.fileId === "string" && store.bucket && store.fileId
            ? { bucket: store.bucket, fileId: store.fileId }
            : typeof store.url === "string" && store.url
            ? { url: store.url }
            : null;
    const at = time(one.at);
    if (typeof one.id !== "string" || !one.id || typeof one.name !== "string" || !one.name || !placed || at === null)
        return null;
    return {
        id: one.id,
        name: one.name,
        kind: typeof one.kind === "string" ? one.kind : "file",
        sizeBytes: typeof one.sizeBytes === "number" && one.sizeBytes >= 0 ? one.sizeBytes : null,
        at,
        audience: one.audience === "chat" ? "chat" : "you",
        store: placed,
        ...(typeof one.fromEncryptedChat === "boolean" ? { fromEncryptedChat: one.fromEncryptedChat } : {}),
    };
}

const parseFiles = (value: unknown): BrickFile[] =>
    Array.isArray(value) ? value.flatMap((one) => parseFile(one) ?? []) : [];

function parseResult(value: unknown): BrickResult | null {
    const one = (value ?? {}) as Record<string, unknown>;
    const at = time(one.at);
    if (typeof one.id !== "string" || !one.id || typeof one.name !== "string" || !one.name || at === null) return null;
    return {
        id: one.id,
        name: one.name,
        sizeBytes: num(one.sizeBytes),
        job: typeof one.job === "string" ? one.job : "",
        ...(typeof one.brick === "string" && one.brick ? { brick: one.brick } : {}),
        at,
        // A state it does not know is shown as not in the chat: never as delivered
        delivery: one.delivery === "delivered" ? "delivered" : one.delivery === "waiting" ? "waiting" : "not_delivered",
    };
}

const parseResults = (value: unknown): BrickResult[] =>
    Array.isArray(value) ? value.flatMap((one) => parseResult(one) ?? []) : [];

/** Orbit's answer for the results whose Brick is gone: the person's own files, with "A deleted Brick" on them. Anything not whole is left out. */
export function parseDeletedBrickResults(value: unknown): BrickResult[] {
    return parseResults((value as { results?: unknown } | null)?.results);
}

/** Where the next page of the results of deleted Bricks starts, when Orbit says there is one. */
export function nextDeletedBrickResultsPage(value: unknown): string | null {
    const next = (value as { next?: unknown } | null)?.next;
    return typeof next === "string" && next !== "" ? next : null;
}

/** The most pages of results of deleted Bricks read in one go (a hundred a time): far more than a person has, and a stop for an answer that never ends. */
const DELETED_RESULTS_PAGES_MAX = 50;

/** Where the next page starts: Orbit's own text, or none when there is no next page. */
const cursorOf = (value: unknown): string | null =>
    typeof value === "string" && value.length > 0 && value.length <= 400 ? value : null;

/**
 * Orbit's answer for one page of one list. Throws when it is not a page (an Orbit that does not page answers with the
 * first look again): a page that was not read is never taken for an empty or a last one.
 */
export function parseBrickFilesPage(value: unknown, section: FileSection): BrickFilesPage {
    const answer = (value ?? {}) as { section?: unknown; files?: unknown; total?: unknown; nextCursor?: unknown };
    if (typeof answer !== "object" || answer.section !== section || !Array.isArray(answer.files))
        throw new Error("Not a page of files");
    const files = parseFiles(answer.files);
    return {
        files,
        total: Math.max(num(answer.total), files.length),
        nextCursor: cursorOf(answer.nextCursor),
        unreadable: answer.files.length - files.length,
    };
}

/** Orbit's answer for a Brick's files. Anything that is not whole is left out. */
export function parseBrickFiles(value: unknown): BrickFiles {
    const answer = (value ?? {}) as {
        made?: { files?: unknown; total?: unknown; artifacts?: unknown; fileTotal?: unknown; nextCursor?: unknown };
        sent?: { files?: unknown; total?: unknown; nextCursor?: unknown };
        results?: unknown;
        computer?: Record<string, unknown> | null;
        count?: unknown;
        bytes?: unknown;
    };
    if (typeof answer !== "object" || !answer.made || !answer.sent) return EMPTY;
    const made = parseFiles(answer.made.files);
    const sent = parseFiles(answer.sent.files);
    const { computer } = answer;
    return {
        results: parseResults(answer.results),
        made: {
            files: made,
            total: Math.max(num(answer.made.total), made.length),
            artifacts: num(answer.made.artifacts),
            fileTotal: Math.max(num(answer.made.fileTotal, made.length), made.length),
            nextCursor: cursorOf(answer.made.nextCursor),
        },
        sent: {
            files: sent,
            total: Math.max(num(answer.sent.total), sent.length),
            nextCursor: cursorOf(answer.sent.nextCursor),
        },
        computer:
            computer && (computer.state === "on" || computer.state === "resting" || computer.state === "off")
                ? {
                      state: computer.state,
                      files: num(computer.files),
                      bytes: num(computer.bytes),
                      savedAt: time(computer.savedAt),
                  }
                : null,
        count: num(answer.count),
        bytes: num(answer.bytes),
    };
}

/** Where a file opens: the uploader's own lasting link, which hands out a fresh one each time; a link is a link. */
export function fileLink(store: FileStore, uploaderUrl: string | undefined = UPLOADER_URL): string | undefined {
    if ("url" in store) return /^https?:\/\//i.test(store.url) ? store.url : undefined;
    if (!uploaderUrl) return undefined;
    const part = (text: string) => text.split("/").map(encodeURIComponent).join("/");
    return `${uploaderUrl.replace(/\/+$/, "")}/chat-file/${part(store.bucket)}/${part(store.fileId)}`;
}

/**
 * The address a Drive tile may read by itself to draw the file: only through the chat's own file server. A file kept as a
 * link elsewhere is asked for there too (it answers for the files it keeps, and nothing else), so no other site is ever
 * reached on its own.
 */
export function previewLink(store: FileStore, uploaderUrl: string | undefined = UPLOADER_URL): string | undefined {
    const link = fileLink(store, uploaderUrl);
    if (!link || !uploaderUrl) return undefined;
    try {
        const here = window.location.href;
        if (new URL(link, here).origin === new URL(uploaderUrl, here).origin) return link;
    } catch {
        return undefined;
    }
    return storedFileLink(link, uploaderUrl);
}

/** The icon family of a file, by its name. */
export function fileIconKind(file: Pick<BrickFile, "name" | "kind">): "sheet" | "image" | "file" {
    if (/\.(xlsx?|csv|ods|numbers)$/i.test(file.name)) return "sheet";
    if (file.kind === "media" || /\.(png|jpe?g|gif|webp|heic|svg|mp4|mov|webm|mp3|wav|m4a)$/i.test(file.name))
        return "image";
    return "file";
}

/** Starts a download of one file in the browser. Changes nothing. Returns false when the file has no link. */
export function downloadFile(
    file: Pick<BrickFile, "name" | "store">,
    document: Document = globalThis.document
): boolean {
    const href = fileLink(file.store);
    if (!href) return false;
    const link = document.createElement("a");
    link.href = href;
    link.download = file.name;
    link.rel = "noopener";
    link.target = "_blank";
    document.body.appendChild(link);
    link.click();
    link.remove();
    return true;
}

/** Starts a download of bytes the game already has in the browser. */
function saveBlob(name: string, blob: Blob, document: Document = globalThis.document): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** What goes in a zip: a file with its own link, or a result of a computer, opened with the person's own sign-in. */
type ZipEntry = Pick<BrickFile, "name" | "store"> | { name: string; load: () => Promise<Blob> };

/**
 * Gives each file in a zip a name of its own, one at a time: the same name twice becomes "name (2).ext". Every name given
 * out is kept, so "a.pdf" twice beside a file really called "a (2).pdf" never gives one name to two files.
 */
export function zipNamer(): (name: string) => string {
    const taken = new Set<string>();
    return (name) => {
        const clean = name.replace(/[\\/:*?"<>|]+/g, "-").trim() || "file";
        let candidate = clean;
        const dot = clean.lastIndexOf(".");
        for (let times = 2; taken.has(candidate.toLowerCase()); times++) {
            candidate = dot > 0 ? `${clean.slice(0, dot)} (${times})${clean.slice(dot)}` : `${clean} (${times})`;
        }
        taken.add(candidate.toLowerCase());
        return candidate;
    };
}

/** One name for each file in the zip: the same name twice becomes "name (2).ext". */
export function zipNames(names: string[]): string[] {
    const give = zipNamer();
    return names.map(give);
}

/** What an export put in the zip. */
export interface EverythingResult {
    /** Files in the zip. */
    added: number;
    /** Files that could not be read, so they are not in it. */
    missed: number;
    /** False when the list itself stopped coming part of the way (a page could not be read): files after that are not in it. */
    complete: boolean;
}

/**
 * One zip with files, put together in the browser from the files' own links. `files` is a list, or the pages of a list
 * as they come (a page that cannot be read ends the walk, and the zip says it is not whole). Files that cannot be read
 * are left out of it, and said: the caller gets how many went in, how many did not, and whether the whole list was
 * read. Nothing is changed.
 */
export async function downloadEverything(
    files: ZipEntry[] | AsyncIterable<ZipEntry[]>,
    zipName: string,
    fetcher: typeof fetch = fetchStoredFile
): Promise<EverythingResult | undefined> {
    const { default: JSZip } = await import("jszip");
    const zip = new JSZip();
    const nameOf = zipNamer();
    let added = 0;
    let missed = 0;
    let complete = true;
    const pages: Iterable<ZipEntry[]> | AsyncIterable<ZipEntry[]> = Array.isArray(files) ? [files] : files;
    try {
        for await (const page of pages) {
            for (const file of page) {
                const name = nameOf(file.name);
                try {
                    if ("load" in file) {
                        // A result of its computer: opened with the person's own sign-in, not from a link
                        // eslint-disable-next-line no-await-in-loop
                        zip.file(name, await file.load());
                        added++;
                        continue;
                    }
                    const href = fileLink(file.store);
                    if (!href) throw new Error("no link");
                    // eslint-disable-next-line no-await-in-loop
                    const response = await fetcher(href);
                    if (!response.ok) throw new Error(`status ${response.status}`);
                    // eslint-disable-next-line no-await-in-loop
                    zip.file(name, await response.blob());
                    added++;
                } catch {
                    missed++;
                }
            }
        }
    } catch (error) {
        console.warn("Could not read the whole list of files", error);
        complete = false;
    }
    if (added === 0) return undefined;
    const blob = await zip.generateAsync({ type: "blob" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = zipName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return { added, missed, complete };
}

export type FilesState = "loading" | "ready" | "failed";
export type SearchState = "idle" | "searching" | "failed";

export interface BrickFilesList {
    /** What the page shows: the files loaded so far, or the files found while a search is shown. */
    files: Readable<BrickFiles>;
    state: Readable<FilesState>;
    /** The words being searched for ("" when none), once Orbit has answered for them. */
    query: Readable<string>;
    search: Readable<SearchState>;
    /** The lists that are loading their next page right now. */
    loadingMore: Readable<ReadonlySet<FileSection>>;
    load(): Promise<void>;
    /** Looks for these words in the names of every file, made and sent (none: back to the newest). True when it was read. */
    find(words: string): Promise<boolean>;
    /** Loads the next page of a list, below the files already shown. True when it was read (or there is no more). */
    more(section: FileSection): Promise<boolean>;
    /**
     * Every file of both lists, a page at a time as the person's own export reads them: the files found while a search
     * is shown, all of them otherwise. A page that cannot be read ends it with an error.
     */
    everyFile(): AsyncGenerator<BrickFile[]>;
    /** Deletes a file the person sent. It goes at once and comes back if Orbit refuses. True when it is gone. */
    deleteSent(fileId: string, onKept?: () => void): Promise<boolean>;
    /** The bytes of a file its computer made, opened with the person's own sign-in. Throws when it cannot be read. */
    openResult(fileId: string): Promise<Blob>;
    /** Downloads a file its computer made. False when it could not be read. */
    downloadResult(result: Pick<BrickResult, "id" | "name">): Promise<boolean>;
    /** Deletes a file its computer made: it goes at once and comes back if Orbit refuses. True when it is gone. */
    deleteResult(fileId: string): Promise<boolean>;
}

/** What an entry that was not whole stands for in an export: a file with nowhere to read it from, counted as missed. */
const unreadableFile = (): BrickFile => ({
    id: "",
    name: "file",
    kind: "file",
    sizeBytes: null,
    at: 0,
    audience: "you",
    store: { url: "" },
});

/** Files of a list after the ones already there, each once. */
const appended = (have: BrickFile[], page: BrickFile[]): BrickFile[] => {
    const seen = new Set(have.map((file) => file.id));
    return [...have, ...page.filter((file) => !seen.has(file.id))];
};

/** One Brick's files for its owner. A read that fails says so; it never shows files it did not read. */
export function brickFilesList(brickId: string): BrickFilesList {
    const files = writable<BrickFiles>(EMPTY);
    const state = writable<FilesState>("loading");
    const query = writable("");
    const search = writable<SearchState>("idle");
    const loadingMore = writable<ReadonlySet<FileSection>>(new Set());
    // What Orbit last said (the first look and the pages after it), what it said for the words being searched for, and
    // the files the person has asked to delete that Orbit has not answered yet. What is shown is the search or else the
    // first look, without the third, so a Delete that fails brings back only its own file, whatever else is in flight.
    let known = EMPTY;
    let found: BrickFiles | undefined;
    let words = "";
    // Counts each search and each load: an answer that belongs to an older one says nothing about the current one
    let turn = 0;
    const going = new Set<FileSection>();
    const pending = new Set<string>();
    // The files Orbit has deleted since the files were last read, and how many: a page that was on its way when one was
    // deleted must not bring it back or take back the count
    const removed = new Set<string>();
    let deletions = 0;
    const without = (from: BrickFiles, ids: ReadonlySet<string>): BrickFiles => {
        const gone = from.sent.files.filter((file) => ids.has(file.id));
        const goneResults = from.results.filter((result) => ids.has(result.id));
        if (gone.length === 0 && goneResults.length === 0) return from;
        return {
            ...from,
            sent: {
                ...from.sent,
                files: from.sent.files.filter((file) => !ids.has(file.id)),
                total: Math.max(0, from.sent.total - gone.length),
            },
            results: from.results.filter((result) => !ids.has(result.id)),
            count: Math.max(0, from.count - gone.length - goneResults.length),
            bytes: Math.max(
                0,
                from.bytes -
                    gone.reduce((total, file) => total + (file.sizeBytes ?? 0), 0) -
                    goneResults.reduce((total, result) => total + result.sizeBytes, 0)
            ),
        };
    };
    // A file Orbit has deleted, taken out of a list and out of every count, whether or not it was loaded there
    const deleted = (from: BrickFiles, id: string, size: number): BrickFiles => ({
        ...from,
        sent: {
            ...from.sent,
            files: from.sent.files.filter((file) => file.id !== id),
            total: Math.max(0, from.sent.total - 1),
        },
        count: Math.max(0, from.count - 1),
        bytes: Math.max(0, from.bytes - size),
    });
    // A result Orbit has deleted, taken out of the list and out of the counts
    const resultGone = (from: BrickFiles, id: string): BrickFiles => without(from, new Set([id]));
    const show = () => files.set(without(found ?? known, pending));
    const flag = () => loadingMore.set(new Set(going));

    return {
        files: { subscribe: files.subscribe },
        state: { subscribe: state.subscribe },
        query: { subscribe: query.subscribe },
        search: { subscribe: search.subscribe },
        loadingMore: { subscribe: loadingMore.subscribe },
        async load() {
            const mine = ++turn;
            state.set("loading");
            try {
                const read = parseBrickFiles(await botApiService.getBrickFiles(brickId));
                if (mine !== turn) return;
                known = read;
                found = undefined;
                removed.clear();
                words = "";
                query.set("");
                search.set("idle");
                show();
                state.set("ready");
            } catch (error) {
                console.warn("Could not read a Brick's files", error);
                if (mine === turn) state.set("failed");
            }
        },
        async find(text) {
            const asked = text.trim();
            const mine = ++turn;
            if (asked === "") {
                // Back to the newest, as loaded before
                found = undefined;
                words = "";
                query.set("");
                search.set("idle");
                show();
                return true;
            }
            search.set("searching");
            try {
                const [made, sent] = await Promise.all([
                    botApiService.getBrickFilesPage(brickId, { section: "made", search: asked }),
                    botApiService.getBrickFilesPage(brickId, { section: "sent", search: asked }),
                ]);
                if (mine !== turn) return true;
                const madePage = parseBrickFilesPage(made, "made");
                const sentPage = parseBrickFilesPage(sent, "sent");
                const sentFiles = sentPage.files.filter((file) => !removed.has(file.id));
                found = {
                    ...known,
                    made: {
                        files: madePage.files,
                        total: known.made.total,
                        artifacts: known.made.artifacts,
                        fileTotal: madePage.total,
                        nextCursor: madePage.nextCursor,
                    },
                    sent: {
                        files: sentFiles,
                        // A file deleted while this was on its way may be in the answer and counted in it
                        total: Math.max(0, sentPage.total - (sentPage.files.length - sentFiles.length)),
                        nextCursor: sentPage.nextCursor,
                    },
                };
                words = asked;
                query.set(asked);
                search.set("idle");
                show();
                return true;
            } catch (error) {
                console.warn("Could not search a Brick's files", error);
                if (mine === turn) {
                    // Files of another search are never shown under these words
                    found = undefined;
                    words = asked;
                    query.set(asked);
                    search.set("failed");
                    show();
                }
                return false;
            }
        },
        async more(section) {
            const shown = found ?? known;
            const cursor = shown[section].nextCursor;
            if (!cursor) return true;
            if (going.has(section)) return true;
            const mine = turn;
            const before = deletions;
            going.add(section);
            flag();
            try {
                const page = parseBrickFilesPage(
                    await botApiService.getBrickFilesPage(brickId, { section, cursor, search: words || undefined }),
                    section
                );
                // The person searched, or the files were read again, while this page was on its way
                if (mine !== turn) return true;
                // A file deleted while this page was on its way is not brought back, and the page's count, which may be from
                // before that, is not taken over the count the deletion already lowered
                const changed = deletions !== before;
                const fresh = changed ? page.files.filter((file) => !removed.has(file.id)) : page.files;
                const add = <T extends { files: BrickFile[]; nextCursor: string | null }>(list: T): T => ({
                    ...list,
                    files: appended(list.files, fresh),
                    nextCursor: page.nextCursor,
                });
                const place = found ?? known;
                const next: BrickFiles =
                    section === "made"
                        ? {
                              ...place,
                              made: {
                                  ...add(place.made),
                                  fileTotal: changed ? place.made.fileTotal : page.total,
                              },
                          }
                        : { ...place, sent: { ...add(place.sent), total: changed ? place.sent.total : page.total } };
                // Read again after the answer came, and only if no other search or read has begun since (`turn`)
                if (found) found = next;
                // eslint-disable-next-line require-atomic-updates
                else known = next;
                show();
                return true;
            } catch (error) {
                console.warn("Could not read more files", error);
                return false;
            } finally {
                going.delete(section);
                flag();
            }
        },
        everyFile() {
            // The words and the lists as they are when the export starts: searching or deleting meanwhile changes
            // nothing about what is exported
            const search = words || undefined;
            return (async function* (): AsyncGenerator<BrickFile[]> {
                for (const section of ["made", "sent"] as const) {
                    let cursor: string | null = null;
                    const seen = new Set<string>();
                    do {
                        const page: BrickFilesPage = parseBrickFilesPage(
                            // eslint-disable-next-line no-await-in-loop
                            await botApiService.getBrickFilesPage(brickId, { section, cursor, search }),
                            section
                        );
                        // Each file once, whatever pages overlap
                        const files = page.files.filter((file) => !seen.has(file.id));
                        for (const file of files) seen.add(file.id);
                        // An entry that was not whole is a file the zip is missing: it is counted as one that could not be read
                        yield [...files, ...Array.from({ length: page.unreadable }, unreadableFile)];
                        // A list that sends the same place twice would never end
                        if (page.nextCursor !== null && page.nextCursor === cursor)
                            throw new Error("The list did not go on");
                        cursor = page.nextCursor;
                    } while (cursor);
                }
            })();
        },
        async openResult(fileId) {
            return await botApiService.getBrickResult(brickId, fileId);
        },
        async downloadResult(result) {
            try {
                saveBlob(result.name, await botApiService.getBrickResult(brickId, result.id));
                return true;
            } catch (error) {
                console.warn("Could not download a result", error);
                return false;
            }
        },
        async deleteResult(fileId) {
            pending.add(fileId);
            show();
            try {
                await botApiService.deleteBrickResult(brickId, fileId);
                known = resultGone(known, fileId);
                if (found) found = resultGone(found, fileId);
                return true;
            } catch (error) {
                console.warn("Could not delete a result", error);
                return false;
            } finally {
                pending.delete(fileId);
                show();
            }
        },
        async deleteSent(fileId, onKept) {
            // The file's size, taken before the answer: by then the person may have cleared the search that loaded it
            const size = [...(found?.sent.files ?? []), ...known.sent.files].find(
                (file) => file.id === fileId
            )?.sizeBytes;
            pending.add(fileId);
            show();
            try {
                const answer = (await botApiService.deleteBrickFile(brickId, fileId)) as { keptDays?: unknown } | null;
                // Only an Orbit that says it kept the file gets to promise it can come back
                if (typeof answer?.keptDays === "number" && answer.keptDays > 0) onKept?.();
                removed.add(fileId);
                deletions++;
                // The search shows only the files it found: the first look still counts the file if the search never loaded it
                if (found?.sent.files.some((file) => file.id === fileId)) found = deleted(found, fileId, size ?? 0);
                known = deleted(known, fileId, size ?? 0);
                return true;
            } catch (error) {
                console.warn("Could not delete a file", error);
                return false;
            } finally {
                pending.delete(fileId);
                show();
            }
        },
    };
}

export interface DeletedBrickFilesList {
    results: Readable<BrickResult[]>;
    /** True when the last read failed (not the same as nothing to show): the page says so and offers to read again. */
    failed: Readable<boolean>;
    load(): Promise<void>;
    /** Forgets everything shown and any read still on its way (the account or Orbit changed in place). */
    reset(): void;
    /** Downloads one, read with the person's own sign-in. False when it could not be read. */
    downloadResult(result: Pick<BrickResult, "id" | "name">): Promise<boolean>;
    /** Deletes one: it goes at once and comes back if Orbit refuses. True when it is gone. */
    deleteResult(fileId: string): Promise<boolean>;
}

/**
 * What a person's Bricks' computers made, that no Brick of theirs is left to show (its Brick was deleted). The files are theirs and stay for the days in Limits or
 * until they delete them. A read that fails shows nothing it did not read.
 */
export function deletedBrickFilesList(): DeletedBrickFilesList {
    const results = writable<BrickResult[]>([]);
    const failed = writable(false);
    let known: BrickResult[] = [];
    const pending = new Set<string>();
    // Only the latest read shows: a slow answer to an earlier one (or to one made for the account before) never covers what is there now
    let reads = 0;
    const show = () => results.set(known.filter((result) => !pending.has(result.id)));
    return {
        results: { subscribe: results.subscribe },
        failed: { subscribe: failed.subscribe },
        reset() {
            reads++;
            known = [];
            pending.clear();
            failed.set(false);
            show();
        },
        async load() {
            const mine = ++reads;
            try {
                // Every page, so a person with many results from deleted Bricks sees them all (a hundred at a time from Orbit)
                const all: BrickResult[] = [];
                const seen = new Set<string>();
                let cursor: string | null = null;
                for (let page = 0; page < DELETED_RESULTS_PAGES_MAX; page++) {
                    // One page after another on purpose: each page says where the next one starts
                    // eslint-disable-next-line no-await-in-loop
                    const answer: unknown = await botApiService.getDeletedBrickResults(cursor);
                    for (const result of parseDeletedBrickResults(answer)) {
                        if (!seen.has(result.id)) {
                            seen.add(result.id);
                            all.push(result);
                        }
                    }
                    cursor = nextDeletedBrickResultsPage(answer);
                    if (!cursor) break;
                }
                if (mine !== reads) return;
                known = all;
                failed.set(false);
                show();
            } catch (error) {
                console.warn("Could not read the files of deleted Bricks", error);
                if (mine === reads) failed.set(true);
            }
        },
        async downloadResult(result) {
            try {
                saveBlob(result.name, await botApiService.getOwnBrickResult(result.id));
                return true;
            } catch (error) {
                console.warn("Could not download a result", error);
                return false;
            }
        },
        async deleteResult(fileId) {
            pending.add(fileId);
            show();
            try {
                await botApiService.deleteOwnBrickResult(fileId);
                known = known.filter((result) => result.id !== fileId);
                return true;
            } catch (error) {
                console.warn("Could not delete a result", error);
                return false;
            } finally {
                pending.delete(fileId);
                show();
            }
        },
    };
}
