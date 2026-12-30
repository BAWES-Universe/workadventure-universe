import { botIdFromChatId } from "./BotChatStatus";

const stages = ["pause", "why", "less", "owner", "key", "requested", "changed"] as const;
const intervals = [480, 720, 1440] as const;
type Interval = (typeof intervals)[number];

export interface GoalPause {
    sender: string;
    botId: string;
    stage: (typeof stages)[number];
    canRaise: boolean;
    resumesAt: string;
    intervals: Interval[];
}

/** Keep the ordinary text bubble even when its optional controls are unknown or invalid. */
export function readGoalPause(
    sender: string | null | undefined,
    content: Record<string, unknown>
): GoalPause | undefined {
    const botId = botIdFromChatId(sender);
    const value = content["universe.goal_pause"];
    if (!sender || !botId || content.msgtype !== "m.text" || !value || typeof value !== "object") return undefined;
    const { v, stage, canRaise, resumesAt, intervals: offered } = value as Partial<GoalPause> & { v?: unknown };
    if (
        v !== 1 ||
        !stage ||
        !stages.includes(stage) ||
        typeof canRaise !== "boolean" ||
        (stage === "owner" && !canRaise) ||
        typeof resumesAt !== "string" ||
        !Number.isFinite(Date.parse(resumesAt)) ||
        !Array.isArray(offered) ||
        offered.length > intervals.length ||
        offered.some((minutes) => !intervals.includes(minutes)) ||
        new Set(offered).size !== offered.length
    )
        return undefined;
    return { sender, botId, stage, canRaise, resumesAt, intervals: offered };
}

export function ownGoalPause(
    pause: GoalPause | undefined,
    partnerId?: string,
    brickId?: string
): GoalPause | undefined {
    return pause && pause.sender === partnerId && pause.botId === brickId ? pause : undefined;
}

/** Also checked at tap time, since timers can be delayed in background tabs. */
export function goalPauseRemaining(pause: GoalPause, now = Date.now()): number {
    return Math.max(0, Date.parse(pause.resumesAt) - now);
}

/** A tap says the same words as typing. Only the Brick decides what a reply can change. */
export function goalPauseChoices(pause: GoalPause, ar: boolean): string[] {
    if (pause.stage === "less") {
        const labels = {
            480: ar ? "كل ٨ ساعات" : "Every 8 hours",
            720: ar ? "مرّتين في اليوم" : "Twice a day",
            1440: ar ? "مرّة في اليوم" : "Once a day",
        };
        return pause.intervals.map((minutes) => labels[minutes]);
    }
    if (pause.stage !== "pause" && pause.stage !== "why") return [];
    const more = ar ? "اطلب المزيد" : "Ask for more";
    const raise = ar ? "ارفع حصة الأهداف" : "Raise the goals share";
    return [
        ar ? "استخدم مفتاح الذكاء الاصطناعي الخاص بي" : "Use my own AI key",
        ar ? "تحقّق بوتيرة أقل" : "Check less often",
        pause.canRaise ? raise : more,
    ];
}

/** Under the choices of "How often should I check?": only the choices' own words are understood, so the note says that and no more. */
export function goalPauseTypedNote(ar: boolean): string {
    return ar ? "اضغط على أحدها، أو اكتب نصّه." : "Tap one, or type its words.";
}

/** Destinations are local constants. Never open a URL supplied by a chat event. */
export function goalPausePage(pause: GoalPause): string | undefined {
    if (pause.stage === "key") return "/admin/you/ai-keys";
    if (pause.stage === "owner" && pause.canRaise) return "/admin/ai-providers#limits";
    return undefined;
}
