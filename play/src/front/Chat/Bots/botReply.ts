import { get, writable } from "svelte/store";
import type { Readable } from "svelte/store";

/** Stop and "Finish it" on a bot's steps line (#2346), given by the chat the line is drawn in. */
export interface BotReplyActions {
    /** Whether the reply is the reader's own: only they are offered Stop and "Finish it". */
    isMine: (askedBy: number | string | undefined) => boolean;
    /** Stops that reply and no other. */
    stop: (replyId: string) => Promise<void>;
    /** The reply the message box is offering Stop for: its line offers no second one. */
    composerStops?: Readable<string | undefined>;
    /** Sends words as the reader's own message. */
    say: (words: string) => Promise<void>;
    /** A bubble, where the words must name the bot. */
    named: boolean;
}

export const BOT_REPLY_CONTEXT = "botReplyActions";
/** The event a direct chat sends for Stop; the bot server acts on the sender's own reply in that room. */
export const BOT_STOP_EVENT = "universe.stop";
/** In a bubble Stop is a chat line everyone reads; its id starts with this, and the bot stops by the mark, never by the words (bots: ToolSteps). */
export const BOT_STOP_ID_PREFIX = "universe-stop-";

/** By file written in parts: the start of the newest line about it, so only that line draws its card. */
export const latestBuilds = writable<ReadonlyMap<string, number>>(new Map());

export function noteBuild(id: string, startedAt: number): void {
    if ((get(latestBuilds).get(id) ?? -1) >= startedAt) return;
    latestBuilds.update((builds) => new Map(builds).set(id, startedAt));
}
