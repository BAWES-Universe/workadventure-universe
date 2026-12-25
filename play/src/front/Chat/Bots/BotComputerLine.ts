import { botIdFromChatId } from "./BotChatStatus";

/**
 * The line a Brick puts in its direct chat about its computer: the work is done, or what the person pressed. One notice the bot
 * server sends, carrying `universe.computer`; drawn as a quiet line in the person's language, never a bubble.
 */
export type ComputerLineWhat = "done" | "stopped" | "took over" | "handed back";
const WHAT: readonly string[] = ["done", "stopped", "took over", "handed back"];

export interface BotComputerLine {
    jobId: string;
    what: ComputerLineWhat;
}

/** The line a bot's notice carries, or undefined when it is anything else, or not sent by a bot. */
export function readBotComputerLine(
    sender: string | null | undefined,
    content: Record<string, unknown> | undefined
): BotComputerLine | undefined {
    if (!content || !botIdFromChatId(sender) || content.msgtype !== "m.notice") return undefined;
    const field = content["universe.computer"];
    if (!field || typeof field !== "object") return undefined;
    const { jobId, what } = field as Record<string, unknown>;
    if (typeof jobId !== "string" || !jobId || jobId.length > 64 || typeof what !== "string" || !WHAT.includes(what)) {
        return undefined;
    }
    return { jobId, what: what as ComputerLineWhat };
}

/**
 * The job whose "done" line is the last thing said about the computer: nothing from the person has followed it, so its work is over
 * even while Orbit still holds the computer for it for a little while. Undefined otherwise.
 */
export function doneJobId(
    messages: ReadonlyArray<{ isMyMessage?: boolean; computerLine?: BotComputerLine }>
): string | undefined {
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (message.isMyMessage) return undefined;
        if (message.computerLine) return message.computerLine.what === "done" ? message.computerLine.jobId : undefined;
    }
    return undefined;
}
