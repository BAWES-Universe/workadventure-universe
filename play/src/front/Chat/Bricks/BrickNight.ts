import { botApiService } from "../../external-modules/bots/services/BotApiService";

/**
 * "Go over our chats at night" on a Brick's page (universe-ux #135): whether it is on, and the notes of its last night. Read from
 * Orbit with the person's own session; Orbit answers only for their own Brick.
 */

export interface NightNote {
    text: string;
    kind: "save" | "open" | "note";
    /** With "save": what Save keeps for all their Bricks. */
    fact?: string;
}

export interface BrickNightState {
    on: boolean;
    notes: NightNote[];
    /** The night that left them, ISO. */
    notesAt: string | null;
}

export function parseBrickNight(value: unknown): BrickNightState | undefined {
    const { on, notes, notesAt } = (value ?? {}) as Record<string, unknown>;
    if (typeof on !== "boolean" || !Array.isArray(notes)) return undefined;
    return {
        on,
        notes: notes.flatMap((raw: unknown): NightNote[] => {
            const { text, kind, fact } = (raw ?? {}) as Record<string, unknown>;
            if (typeof text !== "string" || !text.trim()) return [];
            if (kind === "save" && typeof fact === "string" && fact.trim()) return [{ text, kind, fact }];
            return [{ text, kind: kind === "open" ? "open" : "note" }];
        }),
        notesAt: typeof notesAt === "string" ? notesAt : null,
    };
}

/** Nothing when it could not be read (also an Orbit that keeps none): the page then shows nothing of it. */
export async function readBrickNight(botId: string): Promise<BrickNightState | undefined> {
    try {
        return parseBrickNight(await botApiService.getOvernight(botId));
    } catch (error) {
        console.warn("Could not read a Brick's night notes", error);
        return undefined;
    }
}

/** "Stop". False when Orbit did not take it. */
export async function stopBrickNight(botId: string): Promise<boolean> {
    try {
        await botApiService.stopOvernight(botId);
        return true;
    } catch (error) {
        console.warn("Could not stop a Brick's night reread", error);
        return false;
    }
}

/** The card id a saved note is kept under, so the same note shows as saved on every device. */
export function noteOfferId(botId: string, notesAt: string | null, index: number): string {
    // Within Orbit's 64 of letters, digits, "-" and "_"
    const brick = botId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 36);
    const at = notesAt ? Math.floor(Date.parse(notesAt) / 1000) || 0 : 0;
    return `night_${brick}_${at.toString(36)}_${index}`;
}
