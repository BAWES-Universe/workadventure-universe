import { botIdFromChatId } from "./BotChatStatus";

/**
 * The line a Brick puts in its direct chat about its computer: the work is done, or what the person pressed. One notice the bot
 * server sends, carrying `universe.computer`; drawn as a quiet line in the person's language, never a bubble.
 */
export type ComputerLineWhat = "done" | "ran" | "stopped" | "took over" | "handed back";
const WHAT: readonly string[] = ["done", "ran", "stopped", "took over", "handed back"];

export interface BotComputerLine {
    jobId: string;
    what: ComputerLineWhat;
    /** With "done" and "ran": the step words the job's card had by then. */
    steps?: number;
}

/** The line a bot's notice carries, or undefined when it is anything else, or not sent by a bot. */
export function readBotComputerLine(
    sender: string | null | undefined,
    content: Record<string, unknown> | undefined
): BotComputerLine | undefined {
    if (!content || !botIdFromChatId(sender) || content.msgtype !== "m.notice") return undefined;
    const field = content["universe.computer"];
    if (!field || typeof field !== "object") return undefined;
    const { jobId, what, steps } = field as Record<string, unknown>;
    if (typeof jobId !== "string" || !jobId || jobId.length > 64 || typeof what !== "string" || !WHAT.includes(what)) {
        return undefined;
    }
    return {
        jobId,
        what: what as ComputerLineWhat,
        ...(typeof steps === "number" && Number.isInteger(steps) && steps >= 0 ? { steps } : {}),
    };
}

/**
 * The job whose work the last thing said about the computer put to rest: nothing from the person has followed it, so its card goes
 * even while Orbit still holds the computer for it for a little while. `steps`: what the card had been told by then. Undefined
 * otherwise.
 */
export function restedJob(
    messages: ReadonlyArray<{ isMyMessage?: boolean; computerLine?: BotComputerLine }>
): { jobId: string; steps?: number } | undefined {
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (message.isMyMessage) return undefined;
        const line = message.computerLine;
        if (line)
            return line.what === "done" || line.what === "ran" ? { jobId: line.jobId, steps: line.steps } : undefined;
    }
    return undefined;
}

/** Whether a job's card rests: the chat said so, and Orbit has no step of it from since. */
export function isRested(job: { id: string; stepDone: number }, rested: ReturnType<typeof restedJob>): boolean {
    return rested?.jobId === job.id && (rested.steps === undefined || job.stepDone <= rested.steps);
}

/**
 * A fixed sentence about the computer (the warning, a pause, carrying on, what stopped the work), said as an ordinary message
 * whose `universe.computer` field names it. The game words it in the person's language; the English body is for other clients.
 */
export const COMPUTER_WORDS = [
    "monthLow",
    "pausedMonth",
    "pausedMonthScreen",
    "pausedRule",
    "pausedRuleScreen",
    "carriedOn",
    "backInLine",
    "canCarryOn",
    "moved",
    "movedNotStarted",
    "stopped",
    "modelFailed",
    "stepLimit",
    "notMeasured",
    "recordFull",
    "broke",
    "endedAllowance",
    "endedRule",
    "endedUnanswered",
    "endedFailed",
    "endedClosed",
] as const;
export interface BotComputerWords {
    words: (typeof COMPUTER_WORDS)[number];
    /** The job's title, where the sentence names it. */
    name: string;
}

export function readBotComputerWords(
    sender: string | null | undefined,
    content: Record<string, unknown> | undefined
): BotComputerWords | undefined {
    if (!content || !botIdFromChatId(sender) || content.msgtype !== "m.text") return undefined;
    const field = content["universe.computer"];
    if (!field || typeof field !== "object") return undefined;
    const { words, name } = field as Record<string, unknown>;
    const known = COMPUTER_WORDS.find((each) => each === words);
    return known && { words: known, name: typeof name === "string" ? name.slice(0, 120) : "" };
}

/** The end of an answer that had to lose a sentence, as the bot server writes it: only that end is worded by the game. */
export const NOT_MEASURED_BODY = "(I left out what I had not measured.)";
