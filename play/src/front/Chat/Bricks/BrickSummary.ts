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
 * the viewer's own Usage. A member who has left (the room keeps them, with only their membership changed) no longer counts; one who is
 * joined or invited does. The roster is read from the membership stores, so a member leaving or joining changes what is shown at once.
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
    const selfAt = members.findIndex((member) => member.id === viewer);
    if (selfAt < 0) return empty;
    const matches = messages.filter(
        (message) => !message.isMyMessage && !message.isQuotedMessage && !message.local && message.brickSummary
    );
    if (!matches.length) return empty;
    const removed = derived(
        matches.map((message) => message.isDeleted),
        (values) => values
    );
    const roster = derived(
        members.map((member) => member.membership),
        (values) => values
    );
    return derived([roster, removed], ([states, deleted]) => {
        const slots = new Map<string, SummarySlot>();
        if (states[selfAt] !== "join") return slots;
        const present = members.filter((_, i) => states[i] === "join" || states[i] === "invite");
        const brick = ownBrickInChat(
            present.map((member) => member.id),
            viewer,
            own
        );
        if (!brick) return slots;
        const sender = brickChatId(brick.id, viewer);
        const partnerAt = members.findIndex((member) => member.id === sender);
        if (!sender || partnerAt < 0 || states[partnerAt] !== "join") return slots;
        let refreshed = false;
        let newerJobs = false;
        for (let i = matches.length - 1; i >= 0; i--) {
            const message = matches[i];
            const card = message.brickSummary;
            if (deleted[i] || !card || card.sender !== sender) continue;
            // A newly delivered marker (an ask, or a Usage card) may invalidate a Usage read already in flight. Older markers coalesce into
            // that one refresh: only the newest of them reads again.
            const refresh = !refreshed && (!!card.asked || !!card.usage);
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
