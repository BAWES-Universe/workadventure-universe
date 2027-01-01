import type { BotData, BotUser } from "../../external-modules/bots/types";
import { botIdFromChatId } from "../Bots/BotChatStatus";
import { NAME_MAX } from "../../external-modules/bots/roomBricksModel";
import type { WokaData, WokaTexture } from "../../Components/Woka/WokaTypes";

/**
 * A person's own Brick (game #1995): a bot that lives in its owner's chats instead of a room on the map. Everyone who is
 * signed in gets one, made once per account by Orbit. Nothing in here talks to a server or reads a store, so every rule
 * can be unit tested.
 */

/** A Brick as Orbit's Bricks routes describe it to its owner. */
export interface BrickCard {
    id: string;
    name: string;
    description: string | null;
    /** The look Orbit keeps for it ("brick-orange"): the game draws it. */
    characterTextureId: string | null;
    enabled: boolean;
    /** The Brick this account got by itself, as opposed to one its owner made. */
    isDefault: boolean;
    createdAt: string;
    /** Its own first words in an empty chat (#1996); none: the game's hello. */
    hello: string | null;
}

/** A Brick its owner deleted (#1996): it waits on the Bricks page with Undo until the day it is gone for good. */
export interface DeletedBrickCard extends BrickCard {
    deletedAt: string;
    goneAt: string;
}

/** A tap on a starter says which one, beside the words it sends; the bot server answers "ideas" with fixed text. */
export const STARTER_KEY = "universe.starter";
export const STARTER_IDEAS = "ideas";
/** The bot server marks its fixed "what I can do" answer, so the game shows the ideas under it. */
export const BRICK_IDEAS_KEY = "universe.brick_ideas";

const LINE_MAX = 300;

export function parseBrickCard(value: unknown): BrickCard | undefined {
    if (!value || typeof value !== "object") return undefined;
    const { id, name, description, characterTextureId, enabled, isDefault, createdAt, hello } = value as Record<
        string,
        unknown
    >;
    if (typeof id !== "string" || !id || typeof name !== "string" || !name.trim()) return undefined;
    return {
        id,
        name: name.trim().slice(0, NAME_MAX),
        description:
            typeof description === "string" && description.trim() ? description.trim().slice(0, LINE_MAX) : null,
        characterTextureId: typeof characterTextureId === "string" && characterTextureId ? characterTextureId : null,
        enabled: enabled !== false,
        isDefault: isDefault === true,
        createdAt: typeof createdAt === "string" ? createdAt : "",
        hello: typeof hello === "string" && hello.trim() ? hello.trim().slice(0, LINE_MAX) : null,
    };
}

function botUser(value: unknown): BotUser | null {
    if (!value || typeof value !== "object") return null;
    const { id, name, email } = value as Record<string, unknown>;
    if (typeof id !== "string" || !id) return null;
    return { id, name: typeof name === "string" ? name : null, email: typeof email === "string" ? email : null };
}

function behaviorTypeOf(value: unknown): "idle" | "patrol" | "social" {
    return value === "patrol" || value === "social" ? value : "idle";
}

/** What Orbit saved of how a Brick behaves, with the circle the page's own groups expect when none is saved. */
function brickBehaviorConfig(value: unknown, behaviorType: "idle" | "patrol" | "social"): BotData["behaviorConfig"] {
    const saved = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const space = saved.assignedSpace as BotData["behaviorConfig"]["assignedSpace"] | undefined;
    return {
        ...saved,
        behaviorType,
        assignedSpace: space && typeof space.radius === "number" ? space : { center: { x: 0, y: 0 }, radius: 0 },
    };
}

/**
 * A Brick as its page shows it (game #1996): the bot page's own data, from Orbit's read of the bot. What the read does
 * not say is taken from its card, so the page never shows a Brick with no name. A Brick stands nowhere on a map.
 */
export function brickPageBot(value: unknown, card: BrickCard): BotData {
    const bot = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
    const text = (key: string): string | undefined => (typeof bot[key] === "string" ? bot[key] : undefined);
    const look = text("characterTextureId") ?? card.characterTextureId ?? "";
    return {
        id: card.id,
        botId: card.id,
        name: text("name")?.trim() || card.name,
        // A read that says null cleared it; only a read that leaves it out falls back to the card
        description: "description" in bot ? text("description") : card.description ?? undefined,
        characterTexture: look,
        characterTextureIds: look ? [look] : [],
        behaviorType: behaviorTypeOf(bot.behaviorType),
        behaviorConfig: brickBehaviorConfig(bot.behaviorConfig, behaviorTypeOf(bot.behaviorType)),
        companionTextureId: text("companionTextureId") ?? null,
        chatInstructions: text("chatInstructions") ?? "",
        aiProviderRef: text("aiProviderRef"),
        aiModel: text("aiModel") ?? null,
        enabled: typeof bot.enabled === "boolean" ? bot.enabled : card.enabled,
        createdAt: text("createdAt") ?? card.createdAt,
        updatedAt: text("updatedAt"),
        createdBy: botUser(bot.createdBy),
        updatedBy: botUser(bot.updatedBy),
    };
}

/** The deleted Bricks of a list as Orbit sends it (`{ deleted: [...] }`), the one gone soonest first. */
export function parseDeletedBricks(value: unknown): DeletedBrickCard[] {
    const list = (value as { deleted?: unknown } | null)?.deleted;
    if (!Array.isArray(list)) return [];
    const cards: DeletedBrickCard[] = [];
    for (const one of list) {
        const card = parseBrickCard(one);
        const { deletedAt, goneAt } = (one ?? {}) as Record<string, unknown>;
        if (!card || typeof goneAt !== "string" || !Number.isFinite(Date.parse(goneAt))) continue;
        if (cards.some((other) => other.id === card.id)) continue;
        cards.push({ ...card, deletedAt: typeof deletedAt === "string" ? deletedAt : "", goneAt });
    }
    return cards.sort((a, b) => Date.parse(a.goneAt) - Date.parse(b.goneAt));
}

/** How many days a deleted Brick waits, as Orbit's list says (`undoDays`); undefined when it does not. */
export function parseUndoDays(value: unknown): number | undefined {
    const days = (value as { undoDays?: unknown } | null)?.undoDays;
    return typeof days === "number" && Number.isFinite(days) && days > 0 ? days : undefined;
}

/**
 * A day as the Bricks page says it: "17 Nov", the day first. English is the one language here whose usual short date
 * can put the month first ("Nov 17"), so it is written the day-first way; every other language keeps its own order.
 * Empty for a date that cannot be read.
 */
export function shortDay(date: string | number | Date, locale?: string): string {
    const day = new Date(date);
    if (Number.isNaN(day.getTime())) return "";
    return day.toLocaleDateString(locale?.toLowerCase().startsWith("en") ? "en-GB" : locale, {
        day: "numeric",
        month: "short",
    });
}

/** A list of Bricks as Orbit sends it (`{ bricks: [...] }`); anything else is no Bricks. */
export function parseBrickCards(value: unknown): BrickCard[] {
    const list = (value as { bricks?: unknown } | null)?.bricks;
    if (!Array.isArray(list)) return [];
    const cards: BrickCard[] = [];
    for (const one of list) {
        const card = parseBrickCard(one);
        if (card && !cards.some((other) => other.id === card.id)) cards.push(card);
    }
    return cards;
}

/** When the Brick was made, in ms; 0 when Orbit did not say. */
export function brickMadeAt(brick: Pick<BrickCard, "createdAt">): number {
    const at = Date.parse(brick.createdAt);
    return Number.isFinite(at) && at > 0 ? at : 0;
}

/**
 * A Brick's chat address. Bot accounts live on the person's own chat server (`@bot_<id>:<server>`), so the server part
 * is the one of the person's own address. Undefined when either part is missing or the id cannot be an address.
 */
export function brickChatId(brickId: string, myChatId: string | null | undefined): string | undefined {
    const server = myChatId?.startsWith("@") ? myChatId.slice(myChatId.indexOf(":") + 1) : undefined;
    if (!server || !myChatId?.includes(":")) return undefined;
    const chatId = `@bot_${brickId}:${server}`;
    return botIdFromChatId(chatId) === brickId ? chatId : undefined;
}

/**
 * The Bricks whose hello the person never saw: each counts as one unread message, in the Brick's row, on the Chats tab
 * and on the chat button. "Never opened" is what the chat server says, not what this device has right now: the account's
 * list of direct chats (shared by every device, and kept after a chat is cleared or left) names the Bricks whose chat was
 * made once. Nothing counts before the chats are online and the Bricks are listed (no "1" that flashes on page load), and
 * a Brick whose chat is opening right now never counts (it is being read).
 */
export interface UnopenedBricksFacts {
    /** The person's Bricks by chat address; undefined until Orbit listed them. */
    bricks: ReadonlyMap<string, BrickCard> | undefined;
    /** The people the account lists a direct chat with (the chat server's `m.direct`); undefined until the chats are loaded. */
    partners: ReadonlySet<string> | undefined;
    /** The chat connection is online. */
    online: boolean;
    /** The Bricks whose chat is being opened right now. */
    opening: ReadonlySet<string>;
    /** The Bricks whose chat this device showed (before the chat server's list says so). */
    openedHere: ReadonlySet<string>;
}

export function unopenedBrickIds(facts: UnopenedBricksFacts): ReadonlySet<string> {
    const { bricks, partners, online, opening, openedHere } = facts;
    const ids = new Set<string>();
    if (!online || !bricks || !partners) return ids;
    for (const [chatId, brick] of bricks) {
        if (partners.has(chatId) || opening.has(brick.id) || openedHere.has(brick.id)) continue;
        ids.add(brick.id);
    }
    return ids;
}

/**
 * The person's own Brick a chat is with: the one other member of the chat is the address of one of their Bricks
 * (`@bot_<id>` on their own server, from their Brick list). A chat with anyone else, or with more people, is not. The
 * chat is named and pictured as that Brick from the first moment, whatever type or name the chat server gives it.
 */
export function ownBrickInChat(
    memberIds: readonly string[],
    myChatId: string | null | undefined,
    bricksByChatId: ReadonlyMap<string, BrickCard>
): BrickCard | undefined {
    const others = memberIds.filter((id) => id !== myChatId);
    if (others.length !== 1) return undefined;
    return bricksByChatId.get(others[0]);
}

/** The Brick looks (#1996), in the order New Brick offers them. Orbit keeps the id; the game draws it. */
export const BRICK_LOOKS = [
    "brick-orange",
    "brick-red",
    "brick-amber",
    "brick-lime",
    "brick-green",
    "brick-teal",
    "brick-sky",
    "brick-blue",
    "brick-violet",
    "brick-pink",
    "brick-white",
    "brick-charcoal",
] as const;
export type BrickLook = (typeof BRICK_LOOKS)[number];
export const DEFAULT_BRICK_LOOK: BrickLook = "brick-orange";

export function isBrickLook(look: string | null | undefined): look is BrickLook {
    return typeof look === "string" && (BRICK_LOOKS as readonly string[]).includes(look);
}

/**
 * The WOKAs a Brick can wear, for the WOKAs tab of New Brick and of a Brick's look picker. The twelve Brick colours are in
 * the same list (the map draws them), and the Bricks tab already shows them, so they are not WOKAs.
 */
export function wokasToWear(catalog: WokaData | null | undefined): WokaTexture[] {
    return (catalog?.woka?.collections ?? [])
        .flatMap((collection) => collection.textures)
        .filter((texture) => !isBrickLook(texture.id));
}

/**
 * The picture of a Brick look. Anything that is not one (no look, or a WOKA, which has its own pictures) is drawn as
 * the Brick everyone gets.
 */
export function brickPictureUrl(look: string | null | undefined): string {
    return `/static/images/bricks/${isBrickLook(look) ? look : DEFAULT_BRICK_LOOK}.png`;
}

/** Whether a bot's message is the fixed "what I can do" answer (only a bot's own plain message can be). */
export function readBrickIdeas(sender: string | null | undefined, content: Record<string, unknown>): boolean {
    return botIdFromChatId(sender) !== undefined && content.msgtype === "m.text" && content[BRICK_IDEAS_KEY] === true;
}

/** On the one message a Brick leaves in its owner's chat with the chat they had with the Brick for guests (#1997). */
export const GUEST_CHAT_KEY = "universe.guest_chat";

/** One line of a chat a guest had with the Brick for guests, as it comes along when they sign in. */
export interface GuestChatLine {
    /** Its stable name in a chat carried in parts: a line sent twice is drawn once. None in a chat carried as one message. */
    id?: string;
    from: "guest" | "brick";
    text: string;
    /** When it was said (ms), on the guest's device. */
    at: number;
    /** The guest's pictures, files and voice note on this line, as they came along (plan v3). */
    media?: CarriedChatMedia[];
    /** The line's text only stands in for its media: it is not drawn. */
    label?: true;
}

/**
 * A guest's picture, file or note in a carried chat: copied into the person's own storage (`url`), or `gone` when the file no
 * longer existed. On its way in, the device names it by its receipt; the message the Brick leaves never holds one.
 */
export interface CarriedChatMedia {
    kind: "file" | "note";
    name: string;
    type: string;
    url?: string;
    gone?: true;
    size?: number;
    duration?: number;
    heard?: string;
    receipt?: string;
}

const CARRIED_MEDIA_MAX = 20;

function readCarriedChatMedia(value: unknown): CarriedChatMedia[] {
    if (!Array.isArray(value)) return [];
    const media: CarriedChatMedia[] = [];
    for (const one of value.slice(0, CARRIED_MEDIA_MAX)) {
        if (!one || typeof one !== "object") continue;
        const { kind, name, type, url, gone, size, duration, heard } = one as Record<string, unknown>;
        if (kind !== "file" && kind !== "note") continue;
        const link = typeof url === "string" && /^https?:\/\//.test(url) ? url : undefined;
        if (!link && gone !== true) continue;
        media.push({
            kind,
            name: typeof name === "string" ? name.slice(0, 255) : "file",
            type: typeof type === "string" ? type.slice(0, 255) : "application/octet-stream",
            ...(link ? { url: link } : { gone: true as const }),
            ...(typeof size === "number" && Number.isFinite(size) && size >= 0 ? { size } : {}),
            ...(typeof duration === "number" && Number.isFinite(duration) && duration >= 0 ? { duration } : {}),
            ...(typeof heard === "string" && heard.trim() ? { heard: heard.trim().slice(0, 4000) } : {}),
        });
    }
    return media;
}

const GUEST_CHAT_LINES_MAX = 500;
const GUEST_LINE_MAX = 4000;

/** The lines of a guest's chat a bot's message carries; none for anyone else's message or anything malformed. */
export function readGuestChat(sender: string | null | undefined, content: Record<string, unknown>): GuestChatLine[] {
    const list = content[GUEST_CHAT_KEY];
    if (botIdFromChatId(sender) === undefined || content.msgtype !== "m.text" || !Array.isArray(list)) return [];
    const lines: GuestChatLine[] = [];
    for (const one of list.slice(-GUEST_CHAT_LINES_MAX)) {
        if (!one || typeof one !== "object") continue;
        const { from, text: said, at, label, id } = one as Record<string, unknown>;
        const media = from === "guest" ? readCarriedChatMedia((one as Record<string, unknown>).media) : [];
        if ((from !== "guest" && from !== "brick") || typeof said !== "string" || (!said.trim() && !media.length))
            continue;
        lines.push({
            ...(typeof id === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(id) ? { id } : {}),
            from,
            text: said.trim().slice(0, GUEST_LINE_MAX),
            at: typeof at === "number" && Number.isFinite(at) && at > 0 ? Math.floor(at) : 0,
            ...(media.length ? { media } : {}),
            ...(media.length && label === true ? { label: true as const } : {}),
        });
    }
    return lines;
}

/** On a Brick's answer: the Bricks it made while answering (#1996). The chat shows a line for each, one tap from its chat. */
export const BRICK_MADE_KEY = "universe.brick_made";
/** A Brick's suggestion of a Brick for a job that keeps coming back (#1996): its own message, right after an answer. */
export const BRICK_OFFER_KEY = "universe.brick_offer";
/** On the person's message that a tap on "Make it" sends: the Brick the card described. */
export const BRICK_MAKE_KEY = "universe.brick_make";

/** A Brick another Brick made (or found, when one of that name was there) while answering. */
export interface MadeBrick {
    id: string;
    name: string;
    /** What it is for, in a few words ("keeps your mum's recipes"). */
    line: string;
    look: string | null;
    /** False when it was already there and the answer only points to it. */
    made: boolean;
}

const MADE_MAX = 5;
// Values must fit the same fields when the owner puts them back.
const PERSONALITY_MAX = 4_000;
const text = (value: unknown, max: number): string =>
    typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

/** The Bricks a bot's message says it made; none for anyone else's message or anything malformed. */
export function readBrickMade(sender: string | null | undefined, content: Record<string, unknown>): MadeBrick[] {
    const list = content[BRICK_MADE_KEY];
    if (botIdFromChatId(sender) === undefined || content.msgtype !== "m.text" || !Array.isArray(list)) return [];
    const made: MadeBrick[] = [];
    for (const one of list.slice(0, MADE_MAX)) {
        if (!one || typeof one !== "object") continue;
        const { id, name, line, look, made: isNew } = one as Record<string, unknown>;
        if (typeof id !== "string" || !id || !text(name, NAME_MAX)) continue;
        if (made.some((other) => other.id === id)) continue;
        made.push({
            id,
            name: text(name, NAME_MAX),
            line: text(line, LINE_MAX),
            look: typeof look === "string" && look ? look : null,
            made: isNew !== false,
        });
    }
    return made;
}

/** On a Brick's answer: what it changed about itself because its owner asked in the chat, for the card with Undo. */
export const BRICK_CHANGED_KEY = "universe.brick_changed";

/** One part of a Brick as it was and as it is now. */
export interface ChangedPart {
    before: string | null;
    after: string;
}

export interface BrickChanged {
    botId: string;
    name?: ChangedPart;
    look?: ChangedPart;
    /** `long`: it changed, but the words are too long to carry in a message, so the card cannot put them back. */
    personality?: ChangedPart | { long: true };
}

function changedPart(value: unknown, max: number): ChangedPart | undefined {
    if (!value || typeof value !== "object") return undefined;
    const { before, after } = value as Record<string, unknown>;
    if (typeof after !== "string" || !after || after.length > max || after !== after.trim()) return undefined;
    if (before !== null && (typeof before !== "string" || before.length > max || before !== before.trim()))
        return undefined;
    return { before: typeof before === "string" ? before : null, after };
}

/** What a bot's message says it changed about itself; nothing for anyone else's message or anything malformed. */
export function readBrickChanged(
    sender: string | null | undefined,
    content: Record<string, unknown>
): BrickChanged | undefined {
    const botId = botIdFromChatId(sender);
    const value = content[BRICK_CHANGED_KEY];
    if (botId === undefined || content.msgtype !== "m.text" || !value || typeof value !== "object") return undefined;
    const { name, look, personality } = value as Record<string, unknown>;
    const changed: BrickChanged = { botId };
    if (name !== undefined) {
        const part = changedPart(name, NAME_MAX);
        if (!part?.before) return undefined;
        changed.name = part;
    }
    if (look !== undefined) {
        const part = changedPart(look, NAME_MAX);
        if (!part || part.before === "" || !isBrickLook(part.after)) return undefined;
        changed.look = part;
    }
    if (personality && typeof personality === "object" && (personality as { long?: unknown }).long === true) {
        changed.personality = { long: true };
    } else if (personality !== undefined) {
        const part = changedPart(personality, PERSONALITY_MAX);
        if (!part) return undefined;
        changed.personality = part;
    }
    return changed.name || changed.look || changed.personality ? changed : undefined;
}

/** A Brick's suggestion as the card shows it and as "Make it" sends it back. */
export interface BrickOffer {
    topic: string;
    /** The question ("You cook a lot. Want a Brick just for recipes?"). */
    ask: string;
    /** The Brick it would make ("Recipe Brick"). */
    name: string;
    /** What that Brick does, in a few words ("It keeps your recipes in one place"). */
    line: string;
    instructions: string;
}

const TOPIC_MAX = 60;
const ASK_MAX = 200;
const OFFER_LINE_MAX = 120;
const INSTRUCTIONS_MAX = 2000;

/** The suggestion a bot's message carries; undefined for anyone else's message or one that lacks a part. */
export function readBrickOffer(
    sender: string | null | undefined,
    content: Record<string, unknown>
): BrickOffer | undefined {
    const offer = content[BRICK_OFFER_KEY];
    if (botIdFromChatId(sender) === undefined || content.msgtype !== "m.text") return undefined;
    if (!offer || typeof offer !== "object") return undefined;
    const { topic, ask, name, line, instructions } = offer as Record<string, unknown>;
    const read: BrickOffer = {
        topic: text(topic, TOPIC_MAX),
        ask: text(ask, ASK_MAX),
        name: text(name, NAME_MAX),
        line: text(line, OFFER_LINE_MAX),
        instructions: typeof instructions === "string" ? instructions.trim().slice(0, INSTRUCTIONS_MAX) : "",
    };
    return read.topic && read.ask && read.name ? read : undefined;
}

/**
 * On a Brick's own message after an answer: Orbit would not carry a computer job on, so the person is offered a new one (GPT's sixth answer, finding 6). The chat shows one
 * button, "Start a new job"; why it cannot carry on is already in the answer's own words.
 */
export const COMPUTER_NEW_JOB_OFFER_KEY = "universe.computer_new_job_offer";
/** On the person's message that a tap on "Start a new job" sends: the job's title, so the Brick starts that job and nothing else. */
export const COMPUTER_NEW_JOB_KEY = "universe.computer_new_job";

const JOB_TITLE_MAX = 200;

/**
 * The job a "Start a new job" card names; undefined for anyone else's message or one without a title. `ask` marks the card that asks BEFORE a paid start ("Start “…” as a new job?",
 * the Brick had a job on record and did not start the new one), and `running` is the job that is still going, as the card says when the new one would start.
 */
export function readNewJobOffer(
    sender: string | null | undefined,
    content: Record<string, unknown>
): { title: string; ask?: true; running?: string } | undefined {
    const offer = content[COMPUTER_NEW_JOB_OFFER_KEY];
    if (botIdFromChatId(sender) === undefined || content.msgtype !== "m.text") return undefined;
    if (!offer || typeof offer !== "object") return undefined;
    const fields = offer as Record<string, unknown>;
    const title = text(fields.title, JOB_TITLE_MAX);
    if (!title) return undefined;
    const running = fields.ask === true ? text(fields.running, JOB_TITLE_MAX) : undefined;
    return { title, ...(fields.ask === true ? { ask: true as const } : {}), ...(running ? { running } : {}) };
}

/** A Brick's offer to connect an App (game #2001), on its own message after an answer: "Connect your calendar?". */
export const APP_OFFER_KEY = "universe.app_offer";
/** What the game sends the room once the person connected an App from that card: the Brick carries on with what they asked. */
export const APP_CONNECTED_EVENT = "universe.app_connected";

/** An offer to connect an App, as the card shows it and as the taps need it. */
export interface AppOffer {
    /** What Orbit keeps "Not now" under ("app google calendar"). */
    topic: string;
    /** The App on Orbit's list: its key and the name people see. */
    app: string;
    name: string;
    /** Which call connects it: "listed" (an App of Orbit's list, and GitHub) or "readyMade". Older messages carry none: "listed". */
    connectKind: "listed" | "readyMade" | "suggested";
    suggestion?: { address: string; source: string };
    quickKey?: string;
    keyed?: boolean;
    /** "new": nothing is connected. "connected": they connected it already, and this Brick may not use it yet. */
    state: "new" | "connected";
    /** Their connection to it, when they have one. */
    connectionId: string | null;
    /** The card's question; empty when they asked for the App by name ("Connect Notion?"). */
    ask: string;
    asked: boolean;
    /** A second choice when the kind of App has others: "Another calendar". Opens the Apps page searching for it. */
    other: { label: string; line: string; search: string } | null;
}

const APP_ASK_MAX = 200;
const APP_NAME_MAX = 60;
const APP_OTHER_MAX = 80;

/** The App offer a bot's message carries; undefined for anyone else's message or one that lacks a part. */
export function readAppOffer(
    sender: string | null | undefined,
    content: Record<string, unknown>
): AppOffer | undefined {
    const offer = content[APP_OFFER_KEY];
    if (botIdFromChatId(sender) === undefined || content.msgtype !== "m.text") return undefined;
    if (!offer || typeof offer !== "object") return undefined;
    const { topic, app, name, connectKind, state, connectionId, ask, asked, other, suggestion, quickKey, keyed } =
        offer as Record<string, unknown>;
    const read: AppOffer = {
        topic: text(topic, TOPIC_MAX),
        app: text(app, 80),
        name: text(name, APP_NAME_MAX),
        connectKind: connectKind === "readyMade" || connectKind === "suggested" ? connectKind : "listed",
        ...(typeof keyed === "boolean" ? { keyed } : {}),
        state: state === "connected" ? "connected" : "new",
        connectionId: typeof connectionId === "string" && connectionId ? connectionId : null,
        ask: text(ask, APP_ASK_MAX),
        asked: asked === true,
        other: null,
    };
    if (other && typeof other === "object") {
        const { label, line, search } = other as Record<string, unknown>;
        const second = {
            label: text(label, APP_OTHER_MAX),
            line: text(line, APP_OTHER_MAX),
            search: text(search, APP_OTHER_MAX),
        };
        if (second.label && second.search) read.other = second;
    }
    // A card that "lets it use" an App it does not name a connection for cannot do that: it signs in instead
    if (read.state === "connected" && !read.connectionId) read.state = "new";
    if (suggestion !== undefined || read.connectKind === "suggested") {
        if (!suggestion || typeof suggestion !== "object" || read.state !== "new" || read.connectKind === "listed")
            return;
        const data = suggestion as Record<string, unknown>;
        const address = publicAppAddress(data.address);
        const source = publicAppAddress(data.source);
        if (!address || !source) return;
        read.suggestion = { address, source };
    }
    if (
        read.connectKind === "listed" &&
        read.state === "new" &&
        typeof quickKey === "string" &&
        /^[a-z0-9_-]{1,80}$/i.test(quickKey)
    ) {
        read.quickKey = quickKey;
    }
    return read.topic && read.app && read.name ? read : undefined;
}

/** For display and handoff only. Orbit performs the actual checks after consent. */
export function publicAppAddress(value: unknown): string | undefined {
    if (
        typeof value !== "string" ||
        value.length > 1024 ||
        !/^https:\/\/[a-z0-9.-]+(?:\/[a-z0-9._~/-]*)?$/i.test(value)
    )
        return;
    try {
        const url = new URL(value);
        if (!url.hostname.includes(".") || /(?:^|\.)localhost$|(?:^|\.)local$|\.\d+$/i.test(url.hostname)) return;
        if (/\/(?:token|secret|key|bearer|api-key)(?:\/|$)|[a-z0-9_-]{36,}/i.test(url.pathname)) return;
        return url.href;
    } catch {
        return;
    }
}

const BOT_WORDS = new Set(["bot", "bots", "brick", "bricks"]);

/**
 * "Bot" and "Brick" are the same word (#1995): searching for either finds every bot and Brick, whatever it is named.
 * Only the whole word counts, so typing a name that starts the same way ("Bo…") lists nobody extra.
 */
export function searchesForBots(search: string): boolean {
    return BOT_WORDS.has(search.trim().toLocaleLowerCase());
}

/**
 * What the bot server tells a device that has no chat with a Brick yet (#1995): the chat they already have, to make it
 * (naming the Brick's chat address), or to ask again in a moment.
 */
export type DirectChatAnswer = { roomId: string } | { create: true; botChatId: string } | { wait: true };

export function parseDirectChatAnswer(value: unknown): DirectChatAnswer | undefined {
    if (!value || typeof value !== "object") return undefined;
    const { roomId, create, botChatId, wait } = value as Record<string, unknown>;
    if (typeof roomId === "string" && roomId.startsWith("!")) return { roomId };
    if (create === true && typeof botChatId === "string" && botIdFromChatId(botChatId) !== undefined) {
        return { create: true, botChatId };
    }
    return wait === true ? { wait: true } : undefined;
}

/** What opening a Brick's chat needs from the game, so the steps can be tested without one. */
export interface OpenBrickChatSteps<Room> {
    /** The person's own chat address. */
    myChatId: string | null | undefined;
    /** Asks the bot server who makes the chat. Undefined when it can't say. */
    ask: (brickId: string, myChatId: string) => Promise<unknown>;
    /** Whether this device already has a chat with that address. */
    hasChatWith: (chatId: string) => boolean;
    /** Whether this device's chat list holds that chat. */
    hasRoom: (roomId: string) => boolean;
    /** Opens the chat with that address: the one this device has, else a new one. */
    openChatWith: (chatId: string) => Promise<Room | undefined>;
    /** Opens a chat this device's list holds. */
    openRoom: (roomId: string) => Promise<Room | undefined>;
    /** Says the chats are still loading, so the person tries again. */
    sayStillLoading: () => void;
    /**
     * Opens the chat screen at once, as the Brick's own (its name, picture and hello), while the chat itself is made or
     * waited for behind it. Called when this device has no chat with the Brick yet; the chat then takes its place.
     */
    showPending?: () => void;
    sleep: (ms: number) => Promise<void>;
    now: () => number;
}

/** How long between two questions while another device makes the chat. */
export const ASK_AGAIN_MS = 1000;
/** The bot server lets another device make the chat when the first has not within 20 seconds: a little longer than that. */
export const ASK_FOR_MS = 24_000;
/** How long a chat the bot server knows may take to reach this device before the person is told to try again. */
export const ROOM_WAIT_MS = 10_000;
const ROOM_LOOK_MS = 250;
/** As long as the bot server keeps a "make it" for one device. */
export const MAKE_IT_FOR_MS = 20_000;

/** Bricks this device was told to make the chat of, and until when: a second tap goes on making it instead of waiting. */
export type MakeItMemory = Map<string, { botChatId: string; until: number }>;

/**
 * Opens the one chat of a person and their Brick (#1995). A device that has the chat opens it. One that has none asks
 * the bot server first, so two devices opening Chats at the same moment never make two: one is told to make it, the
 * others wait for it to arrive. Without an answer the chat opens the way every direct chat does, but never after the
 * bot server said another device is making it: then the person is told to try again.
 */
export async function openBrickChatWith<Room>(
    brickId: string,
    steps: OpenBrickChatSteps<Room>,
    makeIt: MakeItMemory = new Map()
): Promise<Room | undefined> {
    const myChatId = steps.myChatId;
    const ownGuess = brickChatId(brickId, myChatId);
    if (!myChatId || !ownGuess) return undefined;
    if (steps.hasChatWith(ownGuess)) return steps.openChatWith(ownGuess);

    // This device has no chat with the Brick: the screen opens now, and the chat takes its place when it is there
    steps.showPending?.();
    const told = makeIt.get(brickId);
    if (told && told.until > steps.now()) return steps.openChatWith(told.botChatId);

    // One question at a time, each after the answer to the one before: the waits in these loops are the point.
    /* eslint-disable no-await-in-loop */
    const askUntil = steps.now() + ASK_FOR_MS;
    let heardWait = false;
    while (steps.now() < askUntil) {
        const answer = parseDirectChatAnswer(await steps.ask(brickId, myChatId));
        if (!answer) break;
        if ("create" in answer) {
            makeIt.set(brickId, { botChatId: answer.botChatId, until: steps.now() + MAKE_IT_FOR_MS });
            return steps.openChatWith(answer.botChatId);
        }
        if ("roomId" in answer) {
            // The chat exists: it is never made a second time. It reaches this device with the next sync.
            const waitUntil = steps.now() + ROOM_WAIT_MS;
            while (!steps.hasRoom(answer.roomId) && steps.now() < waitUntil) await steps.sleep(ROOM_LOOK_MS);
            if (steps.hasRoom(answer.roomId)) return steps.openRoom(answer.roomId);
            steps.sayStillLoading();
            return undefined;
        }
        heardWait = true;
        await steps.sleep(ASK_AGAIN_MS);
        if (steps.hasChatWith(ownGuess)) return steps.openChatWith(ownGuess);
    }
    /* eslint-enable no-await-in-loop */
    // Once the bot server said another device is making the chat, this one never makes a second: the person tries again
    if (heardWait) {
        steps.sayStillLoading();
        return undefined;
    }
    return steps.openChatWith(ownGuess);
}
