import { botIdFromChatId } from "./BotChatStatus";

/** A delivery's actions belong only in its owner's one-to-one conversation with this Brick. */
export function isCheckChat(
    myChatId: string | null | undefined,
    partner: string,
    members: readonly { id: string }[]
): boolean {
    return (
        !!myChatId &&
        partner !== myChatId &&
        members.some(({ id }) => id === partner) &&
        members.every(({ id }) => id === myChatId || id === partner)
    );
}

/** A position in this one message, never a subject or source id to send to Orbit. */
export interface BotCheck {
    brickId: string;
    itemId: string;
    runId: string;
    names: (string | null)[];
}

// Orbit's Brick, item and run ids are UUIDs (RFC 9562 §4). Never compose a route from arbitrary message text.
export const isCheckId = (id: unknown): id is string =>
    typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);

// Match the existing raised list's technical maximum in Orbit's brick-check-records.ts.
const MAX_RAISED = 50;

export function readBotCheck(
    sender: string | undefined,
    content: Record<string, unknown>,
    direct: boolean
): BotCheck | undefined {
    const brickId = botIdFromChatId(sender);
    if (!direct || !isCheckId(brickId) || content.msgtype !== "m.text" || content["net.bawes.universe.alone"] !== true)
        return;
    const field = content["universe.check"] as Record<string, unknown> | null;
    if (field?.v !== 1 || !isCheckId(field.itemId) || !isCheckId(field.runId)) return;
    const { items } = field;
    if (!Array.isArray(items) || !items.length || items.length > MAX_RAISED) return;
    // Never shift a later item into the place of a missing or malformed name.
    const names = items.map((one: unknown) => {
        const name = (one as { name?: unknown } | null)?.name;
        return typeof name === "string" ? name.replace(/\s+/g, " ").trim() || null : null;
    });
    return { brickId, itemId: field.itemId, runId: field.runId, names };
}
