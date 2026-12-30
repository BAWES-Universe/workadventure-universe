import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import * as Sentry from "@sentry/node";
import { FileNotFoundError } from "./FileNotFoundError";
import type { FileSystemInterface } from "./FileSystemInterface";
import { isHistoryCopy } from "./RecoveryCopy";

/*
 * A room's file is the only place its areas and objects are. Before it is overwritten or removed, what it holds is
 * copied to __history/<folder>/<room>.wam.history-<UTC time>-<room hash>-<random>.bak. To restore a room, copy one of these back over the
 * .wam. The folder is apart from the rooms, so deleting or replacing a room's folder leaves its history in place.
 */

export const HISTORY_FOLDER = "__history/";

/** Whether a path is the history folder or something in it. Folder deletions leave it alone. */
export function isInHistory(key: string): boolean {
    return `${path.posix.normalize(`/${key}`)}/`.startsWith(`/${HISTORY_FOLDER}`);
}

/** Ordinary edits keep one copy in this time. A save that removes an area or an object always keeps one. */
const COPY_EVERY_MS = 10 * 60 * 1000;
const KEEP_FOR_MS = 30 * 24 * 60 * 60 * 1000;
/** A room nobody touched for a month still has these. */
const KEEP_AT_LEAST = 10;

const lastCopies = new WeakMap<FileSystemInterface, Map<string, number>>();

/** The ids of a room's areas and objects, or undefined where the content is not a room's file. */
export function roomContents(content: string): { areas: string[]; entities: string[] } | undefined {
    try {
        const wam = JSON.parse(content) as { areas?: unknown; entities?: unknown };
        if (typeof wam !== "object" || wam === null) return undefined;
        const areas = Array.isArray(wam.areas) ? (wam.areas as { id?: unknown }[]) : [];
        return {
            areas: areas.map((area, index) => (typeof area?.id === "string" ? area.id : String(index))),
            entities: Object.keys((wam.entities ?? {}) as object),
        };
    } catch {
        return undefined;
    }
}

function removesSomething(before: string, after: string): boolean {
    const old = roomContents(before);
    const next = roomContents(after);
    if (!old || !next) return true;
    const areas = new Set(next.areas);
    const entities = new Set(next.entities);
    return old.areas.some((id) => !areas.has(id)) || old.entities.some((id) => !entities.has(id));
}

function reportEmptied(key: string, before: string, after: string): void {
    const old = roomContents(before);
    const next = roomContents(after);
    if (!old?.areas.length || next?.areas.length) return;
    const message = "A save removed every area of a room";
    console.warn(`[${new Date().toISOString()}] ${message}: ${key} had ${old.areas.length}`);
    Sentry.captureMessage(message, { level: "warning", extra: { key, areas: old.areas.length } });
}

/** Tells rooms apart where a long name had to be cut. */
function roomHash(key: string): string {
    return createHash("sha256")
        .update(path.posix.normalize(`/${key}`))
        .digest("hex")
        .slice(0, 8);
}

/** Disks refuse a file name over 255 bytes. */
function copyStem(key: string): string {
    let name = "";
    for (const character of path.posix.basename(key, ".wam")) {
        if (Buffer.byteLength(name + character) > 200) break;
        name += character;
    }
    // A dot left at the cut would make "..", which the disk store refuses.
    return `${name.replace(/\.+$/, "")}.wam.history-`;
}

function folderOf(key: string): string {
    const folder = path.posix.dirname(key);
    return folder === "." || folder === "/" ? "" : `${folder.replace(/^\/+/, "")}/`;
}

async function removeOldCopies(fileSystem: FileSystemInterface, key: string, now: number): Promise<void> {
    const folder = HISTORY_FOLDER + folderOf(key);
    const stem = copyStem(key);
    const hash = `-${roomHash(key)}-`;
    const copies = (await fileSystem.listFiles(folder))
        .filter((name) => name.startsWith(stem) && name.includes(hash) && isHistoryCopy(name))
        // The names hold the time, so the newest sort last.
        .sort();
    const oldest = new Date(now - KEEP_FOR_MS).toISOString().replace(/[-:.]/g, "");
    for (const name of copies.slice(0, -KEEP_AT_LEAST)) {
        // eslint-disable-next-line no-await-in-loop
        if (name.slice(stem.length) < oldest) await fileSystem.deleteFiles(folder + name);
    }
}

/** A name already taken holds something else: never counted as a copy of this. */
async function writeCopy(fileSystem: FileSystemInterface, key: string, content: string, now: number): Promise<void> {
    const stamp = new Date(now).toISOString().replace(/[-:.]/g, "");
    const start = `${HISTORY_FOLDER}${folderOf(key)}${copyStem(key)}${stamp}-${roomHash(key)}-`;
    for (let attempt = 0; attempt < 3; attempt++) {
        // eslint-disable-next-line no-await-in-loop
        if (await fileSystem.writeStringAsFileIfAbsent(`${start}${randomBytes(3).toString("hex")}.bak`, content))
            return;
    }
    throw new Error(`Could not find a free name for a history copy of ${key}`);
}

/**
 * Call before a room's file is overwritten with `next`, or removed (no `next`). Throws where something would be
 * removed and no copy of it could be made, so that the change does not happen.
 */
export async function keepRoomHistory(fileSystem: FileSystemInterface, key: string, next?: string): Promise<void> {
    if (!key.endsWith(".wam")) return;
    let current: string;
    try {
        current = await fileSystem.readFileAsString(key);
    } catch (error) {
        if (error instanceof FileNotFoundError) return;
        throw error;
    }
    if (current === next) return;

    const destructive = next === undefined || removesSomething(current, next);
    let kept = lastCopies.get(fileSystem);
    if (!kept) lastCopies.set(fileSystem, (kept = new Map<string, number>()));
    const now = Date.now();
    if (!destructive && now - (kept.get(key) ?? 0) < COPY_EVERY_MS) return;

    try {
        await writeCopy(fileSystem, key, current, now);
    } catch (error) {
        if (destructive) throw error;
        console.error(`[${new Date().toISOString()}] Could not keep a history copy of ${key}`, error);
        Sentry.captureException(error);
        return;
    }
    kept.set(key, now);
    if (next !== undefined) reportEmptied(key, current, next);
    await removeOldCopies(fileSystem, key, now).catch((error: unknown) => {
        console.warn("Could not remove old history copies of", key, error);
    });
}
