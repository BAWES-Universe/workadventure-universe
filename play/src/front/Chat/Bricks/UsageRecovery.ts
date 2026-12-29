import { botIdFromChatId } from "../Bots/BotChatStatus";
import type { TranslationFunctions } from "../../../i18n/i18n-types";
import type { GoalItem } from "./BrickGoals";

export interface UsageRecovery {
    product: "apps" | "instant" | "goals";
    botId: string;
    resumesAt: string;
}

/** Only a private, bot-initiated message can supply these actions. The sender owns the bot ID.
 * Never take navigation targets or person IDs from event content or from text written by a model.
 */
export function readUsageRecovery(
    sender: string | null | undefined,
    content: Record<string, unknown>
): UsageRecovery | undefined {
    const botId = botIdFromChatId(sender);
    const field = content["universe.usage_recovery"];
    if (!botId || content.msgtype !== "m.text" || content["net.bawes.universe.alone"] !== true) return undefined;
    if (!field || typeof field !== "object") return undefined;
    const { product, resumesAt } = field as Record<string, unknown>;
    if (product !== "goals" && product !== "apps" && product !== "instant") return undefined;
    if (typeof resumesAt !== "string" || !Number.isFinite(Date.parse(resumesAt))) return undefined;
    return { botId, product, resumesAt };
}

/** A manual Run has no chat message. Build its label from the schedule, never the person's instructions. */
export function goalRecoveryText(
    item: Pick<GoalItem, "kind" | "cadence">,
    resumesAt: string,
    ll: TranslationFunctions,
    locale: string
): string {
    const words = ll.chat.brick.usage;
    const { kind, cadence } = item;
    let name = words.recoveryTask();
    if (kind === "watch") name = words.recoveryWatch();
    if (kind === "goal") name = words.recoveryGoalName();
    if (kind === "schedule") {
        name = words.recoveryRoutine();
        if (cadence.type === "every" && cadence.minutes === 60) name = words.recoveryHourly();
        if (cadence.type === "daily" && (cadence.days.length === 0 || cadence.days.length === 7))
            name = words.recoveryDaily();
        if (cadence.type === "daily" && cadence.days.length === 1) name = words.recoveryWeekly();
    }
    if (!resumesAt) return words.recoveryUnknown({ name });
    const time = new Date(resumesAt).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
    return words.recoveryGoal({ name, time });
}
