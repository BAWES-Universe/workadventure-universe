import { derived, readable, type Readable } from "svelte/store";
import type { ChatRoomMember } from "../Connection/ChatConnection";
import type { MyUsage } from "../Bricks/Usage";
import type { BotStep } from "./BotSteps";

export const APP_OWNER = Symbol("appOwner");
export interface AppOwner {
    sender: Readable<string | undefined>;
    usage: Readable<MyUsage | undefined>;
    failed: Readable<boolean>;
    refresh: () => Promise<void>;
    open: (request: { receiptId: string | undefined }) => void;
    /** Opens the Search Apps list, where an App of their own account is connected. */
    useOwn: () => void;
}

/** The active viewer and one of their own Bricks must still be the only members, even after an invite. */
export function ownerSender(
    direct: boolean,
    viewer: string | undefined | null,
    members: readonly Pick<ChatRoomMember, "id" | "membership">[],
    own: ReadonlyMap<string, unknown>
): Readable<string | undefined> {
    if (!direct || !viewer || !members.length) return readable(undefined);
    return derived(
        members.map((m) => m.membership),
        (states) => {
            const active = members.filter((_, i) => states[i] === "join" || states[i] === "invite");
            const joined = (id: string) => states[members.findIndex((member) => member.id === id)] === "join";
            const bot = active.find((m) => m.id !== viewer && own.has(m.id));
            return active.length === 2 && bot && joined(viewer) && joined(bot.id) ? bot.id : undefined;
        }
    );
}

export type Research = {
    kind: "sources" | "web" | "pages" | "search";
    payer: "credit" | "own";
    fallback?: true;
    receipt?: string;
};

/** The event only selects a receipt in the viewer's own Usage. Never take figures, names or links from it. */
export function readResearch(value: unknown): Research | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const { kind, payer, fallback, receipt } = value as Record<string, unknown>;
    if (kind !== "sources" && kind !== "web" && kind !== "pages" && kind !== "search") return undefined;
    if (payer !== "credit" && payer !== "own") return undefined;
    if (Object.keys(value).some((key) => !["kind", "payer", "fallback", "receipt"].includes(key))) return undefined;
    if (fallback !== undefined && fallback !== true) return undefined;
    if (receipt !== undefined && (payer !== "credit" || typeof receipt !== "string" || !/^[\w-]{1,64}$/.test(receipt)))
        return undefined;
    return {
        kind,
        payer,
        ...(fallback ? { fallback: true } : {}),
        ...(typeof receipt === "string" ? { receipt } : {}),
    };
}

export type AppStep = BotStep & { research: Research };
export function appSteps(steps: BotStep[]): AppStep[] {
    return steps.filter((s): s is AppStep => !!s.research);
}

/** The total on the receipt is per task, across its actions. Report it once, relative to the same month's Usage line. */
export function shareOfMonth(
    usage: MyUsage | undefined,
    receipt: string | undefined,
    locale: string
): string | undefined {
    const money = usage?.apps;
    if (!receipt || !money || money.unavailable || money.kind !== "monthly" || !money.renewsAt || !usage?.version)
        return undefined;
    const task = usage.activity.find((a) => a.id === receipt);
    if (
        !task ||
        task.category !== "apps" ||
        task.payer !== "you" ||
        task.state !== "done" ||
        task.unknownOutcome ||
        (task.outcome !== "done" && task.outcome !== "partial") ||
        task.refundPendingMicros ||
        task.spentMicros === null ||
        !Number.isSafeInteger(task.spentMicros) ||
        task.spentMicros < 0 ||
        !Number.isSafeInteger(money.totalMicros) ||
        money.totalMicros <= 0
    )
        return undefined;
    // Orbit lib/credit-values.ts uses UTC calendar months. A past receipt must never use this month's denominator.
    const stamp = new Date(usage.version);
    const start = Date.UTC(stamp.getUTCFullYear(), stamp.getUTCMonth(), 1);
    const end = Date.UTC(stamp.getUTCFullYear(), stamp.getUTCMonth() + 1, 1);
    const at = Date.parse(task.at);
    if (!(at >= start && at < end) || Date.parse(money.renewsAt) !== end) return undefined;
    return new Intl.NumberFormat(locale, { style: "percent", maximumSignificantDigits: 3 }).format(
        task.spentMicros / money.totalMicros
    );
}
