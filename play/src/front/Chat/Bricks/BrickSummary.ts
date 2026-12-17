import { derived, readable, type Readable } from "svelte/store";
import { botIdFromChatId } from "../Bots/BotChatStatus";
import type { ChatMessage, ChatRoomMember } from "../Connection/ChatConnection";
import { brickChatId, ownBrickInChat, type BrickCard } from "./Brick";
import type { CreditCategory } from "./Usage";

/** The event is an instruction to display the viewer's own state. It never supplies a balance or an owner. */
export interface BrickSummary {
    sender: string;
    usage?: number;
    jobs?: number;
    asked?: { at: number; category: CreditCategory };
}

function stampOf(raw: unknown, request = false): number | undefined {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    if (Object.keys(raw).some((key) => key !== "at" && !(request && key === "category"))) return undefined;
    const at = (raw as { at?: unknown }).at;
    return typeof at === "number" && at > 0 && Number.isSafeInteger(at) && Number.isFinite(new Date(at).getTime())
        ? at
        : undefined;
}

export function readBrickSummary(
    sender: string | undefined,
    content: Record<string, unknown>
): BrickSummary | undefined {
    if (
        !sender ||
        !botIdFromChatId(sender) ||
        content.msgtype !== "m.text" ||
        content["universe.forwarded"] !== undefined ||
        content["universe.answered_nearby"] !== undefined ||
        content["universe.guest_chat"] !== undefined
    )
        return undefined;
    const usage = stampOf(content["universe.brick_usage"]);
    const jobs = stampOf(content["universe.brick_jobs"]);
    const raw = content["universe.brick_asked"];
    const at = stampOf(raw, true);
    const category = (raw as { category?: unknown } | undefined)?.category;
    const asked = at && (category === "apps" || category === "computer") ? ({ at, category } as const) : undefined;
    return usage || jobs || asked ? { sender, usage, jobs, asked } : undefined;
}

type SummaryMessage = Pick<ChatMessage, "id" | "isDeleted" | "isMyMessage" | "isQuotedMessage" | "local"> & {
    brickSummary?: BrickSummary;
};

export interface SummarySlot {
    brick: BrickCard;
    usage?: number;
    jobs?: number;
    refresh: boolean;
    live: boolean;
}

/**
 * Only a direct chat where the viewer and the viewer's own Brick have both joined. Other members are not counted: the card only ever reads
 * the viewer's own Usage. Recheck when ownership, membership or deletion changes.
 */
export function brickSummarySlots(
    direct: boolean,
    viewer: string | null | undefined,
    members: readonly Pick<ChatRoomMember, "id" | "membership">[],
    own: ReadonlyMap<string, BrickCard>,
    messages: readonly SummaryMessage[]
): Readable<Map<string, SummarySlot>> {
    const empty = readable(new Map<string, SummarySlot>());
    if (!direct || !viewer) return empty;
    const self = members.find((member) => member.id === viewer);
    const brick = ownBrickInChat(
        members.map((member) => member.id),
        viewer,
        own
    );
    if (!self || !brick) return empty;
    const sender = brickChatId(brick.id, viewer);
    const partner = members.find((member) => member.id === sender);
    if (!sender || !partner) return empty;
    const matches = messages.filter(
        (message) =>
            !message.isMyMessage &&
            !message.isQuotedMessage &&
            !message.local &&
            message.brickSummary?.sender === sender
    );
    if (!matches.length) return empty;
    const removed = derived(
        matches.map((message) => message.isDeleted),
        (values) => values
    );
    return derived([self.membership, partner.membership, removed], ([mine, theirs, deleted]) => {
        const slots = new Map<string, SummarySlot>();
        if (mine !== "join" || theirs !== "join") return slots;
        let refreshed = false;
        let newerJobs = false;
        for (let i = matches.length - 1; i >= 0; i--) {
            const message = matches[i];
            const card = message.brickSummary;
            if (deleted[i] || !card) continue;
            // A newly delivered ask may invalidate an in-flight Usage response. Historical asks coalesce into one refresh.
            const refresh = !refreshed && !!card.asked;
            if (refresh) refreshed = true;
            // Timeline order, independent of what the sender's clock said. Ordinary messages do not age out a card.
            const live = !!card.jobs && !newerJobs;
            if (card.jobs) newerJobs = true;
            if (card.usage || card.jobs || refresh)
                slots.set(message.id, { brick, usage: card.usage, jobs: card.jobs, refresh, live });
        }
        return slots;
    });
}
