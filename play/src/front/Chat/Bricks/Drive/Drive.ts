/**
 * The Drive (approved items 28 and 36): everything a person's Bricks keep for them, in one place. Orbit holds it; this is
 * what its answers hold, and where the window is in it. Nothing here turns a computer on.
 */
import { writable } from "svelte/store";
import { botApiService } from "../../../external-modules/bots/services/BotApiService";
import type { FileStore } from "../BrickFiles";

export interface DriveParts {
    projects: number;
    media: number;
    documents: number;
    other: number;
}

export type DriveItem =
    | {
          type: "file";
          id: string;
          botId: string;
          name: string;
          sizeBytes: number | null;
          at: number;
          from: "you" | "brick";
          store: FileStore;
          fromEncryptedChat?: boolean;
      }
    | { type: "page"; id: string; botId: string; name: string; at: number }
    | { type: "folder"; botId: string; name: string; files: number; at: number };

export interface DriveOverview {
    used: number;
    /** Null until there is an amount: then nothing about a limit is shown. */
    limit: number | null;
    /** They pressed Get more and nobody answered yet. */
    asked: boolean;
    parts: DriveParts;
    bricks: { id: string; name: string; bytes: number }[];
    recent: DriveItem[];
}

export interface DriveClearable {
    trash: { bytes: number; count: number };
    copies: { bytes: number; count: number };
    leftovers: { bytes: number; looking: boolean; bricks: { id: string; name: string }[] };
}

export interface DeletedFile {
    id: string;
    botId: string;
    name: string;
    sizeBytes: number;
    deletedAt: number;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const count = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
const time = (value: unknown): number => {
    const at = Date.parse(text(value));
    return Number.isNaN(at) ? 0 : at;
};
const record = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const rows = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(record) : []);

function storeOf(value: unknown): FileStore | undefined {
    const store = record(value);
    if (text(store.bucket) && text(store.fileId)) return { bucket: text(store.bucket), fileId: text(store.fileId) };
    return text(store.url) ? { url: text(store.url) } : undefined;
}

export function parseDriveItems(value: unknown): DriveItem[] {
    return rows(value).flatMap((one): DriveItem[] => {
        const botId = text(one.botId);
        const name = text(one.name);
        if (!botId || !name) return [];
        const at = time(one.at);
        if (one.type === "folder") return [{ type: "folder", botId, name, files: count(one.files), at }];
        const id = text(one.id);
        if (!id) return [];
        if (one.type === "page") return [{ type: "page", id, botId, name, at }];
        const store = storeOf(one.store);
        if (one.type !== "file" || !store) return [];
        return [
            {
                type: "file",
                id,
                botId,
                name,
                sizeBytes: typeof one.sizeBytes === "number" ? count(one.sizeBytes) : null,
                at,
                from: one.from === "you" ? "you" : "brick",
                store,
                ...(typeof one.fromEncryptedChat === "boolean" ? { fromEncryptedChat: one.fromEncryptedChat } : {}),
            },
        ];
    });
}

/** Orbit's answer for the Drive. Throws when it is not one: a list that was not read is never shown as an empty Drive. */
export function parseDriveOverview(value: unknown): DriveOverview {
    const answer = record(value);
    if (typeof answer.used !== "number" || !Array.isArray(answer.bricks)) throw new Error("Not a Drive");
    const parts = record(answer.parts);
    return {
        used: count(answer.used),
        limit: typeof answer.limit === "number" && answer.limit > 0 ? answer.limit : null,
        asked: answer.asked === true,
        parts: {
            projects: count(parts.projects),
            media: count(parts.media),
            documents: count(parts.documents),
            other: count(parts.other),
        },
        bricks: rows(answer.bricks).flatMap((one) =>
            text(one.id) ? [{ id: text(one.id), name: text(one.name) || "Brick", bytes: count(one.bytes) }] : []
        ),
        recent: parseDriveItems(answer.recent),
    };
}

export function parseDriveClearable(value: unknown): DriveClearable {
    const answer = record(value);
    if (!answer.trash || !answer.copies) throw new Error("Not what can be cleared");
    const sized = (of: unknown) => ({ bytes: count(record(of).bytes), count: count(record(of).count) });
    const leftovers = record(answer.leftovers);
    return {
        trash: sized(answer.trash),
        copies: sized(answer.copies),
        leftovers: {
            bytes: count(leftovers.bytes),
            looking: leftovers.looking === true,
            bricks: rows(leftovers.bricks).map((one) => ({ id: text(one.id), name: text(one.name) || "Brick" })),
        },
    };
}

export function parseDeletedFiles(value: unknown): DeletedFile[] {
    const answer = record(value);
    if (!Array.isArray(answer.files)) throw new Error("Not the deleted files");
    return rows(answer.files).flatMap((one) =>
        text(one.id) && text(one.name)
            ? [
                  {
                      id: text(one.id),
                      botId: text(one.botId),
                      name: text(one.name),
                      sizeBytes: count(one.sizeBytes),
                      deletedAt: time(one.deletedAt),
                  },
              ]
            : []
    );
}

/** The most that "Free up space" would clear with everything ticked. */
export const clearableBytes = (all: DriveClearable): number => {
    // Without a Deleted files row, selecting copies only moves them there.
    const deleted = all.trash.count > 0 ? all.trash.bytes + all.copies.bytes : 0;
    return deleted + all.leftovers.bytes;
};

/** Whether a file of this size still fits. Always, while there is no amount. */
export const fitsDrive = (drive: Pick<DriveOverview, "used" | "limit">, bytes: number): boolean =>
    drive.limit === null || drive.used + bytes <= drive.limit;

export async function loadDrive(): Promise<DriveOverview> {
    return parseDriveOverview(await botApiService.getDrive());
}

export async function searchDrive(words: string): Promise<DriveItem[]> {
    const answer = record(await botApiService.getDrive(words));
    if (!Array.isArray(answer.found)) throw new Error("Not what was found");
    return parseDriveItems(answer.found);
}

/** Where the Drive window is. */
export type DriveView =
    | { screen: "home" }
    | { screen: "brick"; botId: string }
    | { screen: "computer"; botId: string; path: string }
    | { screen: "free" }
    | { screen: "deleted" };

export const driveView = writable<DriveView>({ screen: "home" });
