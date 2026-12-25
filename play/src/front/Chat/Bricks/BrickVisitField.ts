import { botIdFromChatId } from "../Bots/BotChatStatus";

/**
 * Ending a visit and bringing a Brick back by talking (game #2406). A Brick's direct message says what happened to its
 * visit; "come" is the game's to do, as only it knows where the person stands.
 */
export const BRICK_VISIT_KEY = "universe.brick_visit";

export interface BrickVisitDid {
    did: "left" | "come";
    brickId: string;
    place?: string;
}

/** The field on a Brick's own message; undefined for anyone else's, another Brick's id or anything malformed. */
export function readBrickVisit(
    sender: string | null | undefined,
    content: Record<string, unknown>
): BrickVisitDid | undefined {
    const value = content[BRICK_VISIT_KEY];
    const brickId = botIdFromChatId(sender);
    if (brickId === undefined || content.msgtype !== "m.text" || !value || typeof value !== "object") return undefined;
    const { did, brickId: named, place } = value as Record<string, unknown>;
    if ((did !== "left" && did !== "come") || named !== brickId) return undefined;
    return {
        did,
        brickId,
        ...(typeof place === "string" && place.trim() ? { place: place.trim().slice(0, 100) } : {}),
    };
}
