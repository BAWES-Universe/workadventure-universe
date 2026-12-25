import { parseWakeOffer, WAKE_OFFER_FIELD, type WakeOffer } from "@workadventure/shared-utils/src/WakeOffer";
import { botIdFromChatId } from "./BotChatStatus";

/**
 * A message a Brick said because an App woke it (approved item 44) carries `universe.wake`: the App and when what woke it
 * arrived, drawn as a small centred line above the message ("New in Gmail, 9:05 AM"). Only a bot's own message can carry it.
 */
export interface WakeCaption {
    app: string;
    at: Date;
    /** Orbit's own address of the App's picture, when it has one. */
    logo?: string;
}

/** A name is one short line; a longer one is cut so it can't stretch the chat. */
const APP_MAX = 80;

export function readWakeCaption(
    sender: string | null | undefined,
    content: Record<string, unknown> | undefined
): WakeCaption | undefined {
    if (!content || !botIdFromChatId(sender)) return undefined;
    const field = content["universe.wake"] as Record<string, unknown> | null | undefined;
    if (!field || typeof field !== "object" || field.v !== 1) return undefined;
    const app = typeof field.app === "string" ? field.app.trim().slice(0, APP_MAX) : "";
    const at = typeof field.at === "string" ? new Date(field.at) : undefined;
    if (!app || !at || Number.isNaN(at.getTime())) return undefined;
    const logo =
        typeof field.logo === "string" && /^\/api\/me\/apps\/logo\/[^\s?#]+$/.test(field.logo) ? field.logo : undefined;
    return logo ? { app, at, logo } : { app, at };
}

/** The card of what would wake a Brick, on a bot's own notice. Its words are cut and its picture checked by the parser. */
export function readWakeOffer(
    sender: string | null | undefined,
    content: Record<string, unknown> | undefined
): WakeOffer | undefined {
    if (!content || !botIdFromChatId(sender) || content.msgtype !== "m.notice") return undefined;
    return parseWakeOffer(content[WAKE_OFFER_FIELD]);
}
