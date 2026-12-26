import { botIdFromChatId } from "./BotChatStatus";

/**
 * Why a Brick on its owner's own AI key could not answer (key-refused message, 8 Dec 2026): the bot server sends the owner one card with a
 * reason from a short fixed list, and after the third refusal in a row one more that tells them once. The card holds only what the code
 * decided (the reason, the provider's name from a fixed list, the model's name): no chat text and no words from the provider. The words are
 * the game's own, in the person's language.
 */
export type KeyRefusedReason =
    | "key_turned_down"
    | "request_blocked"
    | "out_of_credit"
    | "model_not_found"
    | "model_refused"
    | "model_no_tools"
    | "busy"
    | "cut_off";

const REASONS: KeyRefusedReason[] = [
    "key_turned_down",
    "request_blocked",
    "out_of_credit",
    "model_not_found",
    "model_refused",
    "model_no_tools",
    "busy",
    "cut_off",
];

export interface BotKeyRefused {
    /** `reply`: the failed reply itself. `notice`: told once after the third refusal in a row. */
    kind: "reply" | "notice";
    reason: KeyRefusedReason;
    /** The key's provider as people know it ("OpenAI"), or "" when the bot server could not name it. */
    provider: string;
    /** The model the Brick replied with, "" when none is shown. */
    model: string;
    /** The card has the two buttons (Pick another model, Use Universe AI for this Brick). */
    wayOut: boolean;
    botId: string;
    botName: string;
}

const PROVIDER_MAX = 40;
const MODEL_MAX = 100;
const NAME_MAX = 120;
/** What a provider's or a model's name may be made of: a name, never a link or markup. */
const PLAIN_NAME = /^[\w.\-:/@+ ()]+$/;

/** What the bot server writes for a provider it has no name for: the same as no name at all, so the card words it its own way ("AI", "Your AI provider"). */
const UNNAMED_PROVIDER = "Your AI provider";

function plain(value: unknown, max: number): string {
    if (typeof value !== "string") return "";
    const clean = value.replace(/\s+/g, " ").trim();
    return clean.length > 0 && clean.length <= max && PLAIN_NAME.test(clean) && !clean.includes("://") ? clean : "";
}

/** The card a bot's notice carries, or undefined when it is anything else, from anyone but a bot, or holds a reason we do not know. */
export function readBotKeyRefused(
    sender: string | null | undefined,
    content: Record<string, unknown>,
    botName: string
): BotKeyRefused | undefined {
    const botId = botIdFromChatId(sender);
    if (!botId || content.msgtype !== "m.notice") return undefined;
    const field = content["universe.key_refused"] as Partial<Record<keyof BotKeyRefused, unknown>> | undefined;
    if (!field || typeof field !== "object") return undefined;
    if (field.kind !== "reply" && field.kind !== "notice") return undefined;
    if (!REASONS.includes(field.reason as KeyRefusedReason)) return undefined;
    return {
        kind: field.kind,
        reason: field.reason as KeyRefusedReason,
        provider: plain(field.provider, PROVIDER_MAX) === UNNAMED_PROVIDER ? "" : plain(field.provider, PROVIDER_MAX),
        model: plain(field.model, MODEL_MAX),
        wayOut: field.wayOut === true,
        botId,
        botName: botName.trim().slice(0, NAME_MAX),
    };
}

/** How long the buttons stay on a card: a day later the key may well be fixed, so only the reason stays. */
export const KEY_REFUSED_BUTTONS_FOR_MS = 24 * 60 * 60 * 1000;

/** The card's buttons show while it is new. A card with no known time (a message still arriving) counts as new. */
export function keyRefusedButtonsFresh(sentAt: Date | null | undefined, now = Date.now()): boolean {
    return !sentAt || now - sentAt.getTime() <= KEY_REFUSED_BUTTONS_FOR_MS;
}
