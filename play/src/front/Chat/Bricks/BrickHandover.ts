import { botApiService } from "../../external-modules/bots/services/BotApiService";

/**
 * A Brick's handover note (universe-ux #145): the draft the Brick writes before it is deleted, and the notes the person saved.
 * The draft lives only on the screen that reads it; what is saved is the lines they ticked, sent with their own session.
 */

export interface HandoverNote {
    did: string[];
    learned: string[];
    open: string[];
    goodbye: string | null;
}

export interface SavedHandover extends HandoverNote {
    id: string;
    botId: string;
    name: string;
    characterTextureId: string | null;
    /** The Brick itself is gone for good. */
    gone: boolean;
}

/** The most one line holds (Orbit's limit). */
export const HANDOVER_LINE_MAX = 300;

const linesOf = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((line): line is string => typeof line === "string" && line.trim() !== "") : [];

export function parseHandoverNote(value: unknown): HandoverNote | undefined {
    const { did, learned, open, goodbye } = (value ?? {}) as Record<string, unknown>;
    if (!Array.isArray(did) || !Array.isArray(learned) || !Array.isArray(open)) return undefined;
    return {
        did: linesOf(did),
        learned: linesOf(learned),
        open: linesOf(open),
        goodbye: typeof goodbye === "string" && goodbye.trim() ? goodbye : null,
    };
}

function parseSaved(value: unknown): SavedHandover | undefined {
    const { id, botId, name, characterTextureId, gone } = (value ?? {}) as Record<string, unknown>;
    const note = parseHandoverNote(value);
    if (!note || typeof id !== "string" || typeof botId !== "string" || typeof name !== "string") return undefined;
    return {
        ...note,
        id,
        botId,
        name,
        characterTextureId: typeof characterTextureId === "string" ? characterTextureId : null,
        gone: gone === true,
    };
}

export type DraftAnswer = { note: HandoverNote } | { refused: "limit" | "failed" };

/** "Read it": the Brick writes its note now. */
export async function readHandoverDraft(botId: string): Promise<DraftAnswer> {
    try {
        const note = parseHandoverNote(await botApiService.writeHandover(botId));
        return note ? { note } : { refused: "failed" };
    } catch (error) {
        console.warn("Could not read a Brick's handover", error);
        return { refused: (error as { status?: unknown } | null)?.status === 429 ? "limit" : "failed" };
    }
}

export type SaveRefusal = "secret" | "full" | "failed";

/**
 * The notes the person saved, newest first. Nothing when it cannot be told (also an Orbit that keeps none): no note is then
 * offered or listed. Kept by the screen that asked, never here, so another account on the same page never sees them.
 */
export async function loadHandovers(): Promise<SavedHandover[] | undefined> {
    try {
        const { handovers } = ((await botApiService.getHandovers()) ?? {}) as { handovers?: unknown };
        if (!Array.isArray(handovers)) return undefined;
        return handovers.map(parseSaved).filter((one): one is SavedHandover => one !== undefined);
    } catch (error) {
        console.warn("Could not read the handover notes", error);
        return undefined;
    }
}

/** "Save handover". Returns why not, or nothing when it is saved. */
export async function saveHandover(botId: string, note: HandoverNote): Promise<SaveRefusal | undefined> {
    try {
        await botApiService.saveHandover({ botId, ...note });
        return undefined;
    } catch (error) {
        const status = (error as { status?: unknown } | null)?.status;
        return status === 422 ? "secret" : status === 409 ? "full" : "failed";
    }
}

/** Returns false when it could not be deleted. */
export async function deleteHandover(id: string): Promise<boolean> {
    try {
        await botApiService.deleteHandover(id);
    } catch (error) {
        if ((error as { status?: unknown } | null)?.status !== 404) {
            console.warn("Could not delete a handover note", error);
            return false;
        }
    }
    return true;
}
