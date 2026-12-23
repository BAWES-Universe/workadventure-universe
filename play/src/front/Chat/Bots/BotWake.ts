import { botIdFromChatId } from "./BotChatStatus";

/**
 * A message a Brick said because an App woke it (approved item 44) carries `universe.wake`: the App and when what woke it
 * arrived, drawn as a small caption above the message ("Shop Inbox · 9:05 AM"). Only a bot's own message can carry it.
 */
export interface WakeCaption {
    app: string;
    at: Date;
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
    return { app, at };
}
