/**
 * Message.svelte with a Brick's reply cards (reply cards, step 2c): the first link's preview, "Show as text",
 * and the cards giving way to plain words when the message is edited or deleted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable, writable } from "svelte/store";
import {
    buildReplyBlocks,
    parseReplyBlocks,
    wordsOutsideCards,
    type ReplyBlocks,
    type ShortlistCard,
} from "@workadventure/shared-utils/src/ReplyCards";
import { lampShortlist } from "@workadventure/shared-utils/src/ReplyCards/fixtures";
import { previewedLinkOf } from "../../../LinkPreview/ChatLinkKind";

// The game reads its page configuration when its modules load
vi.hoisted(() => {
    (window as unknown as { env: unknown }).env = {};
});

// The generated message types are not what is under test
vi.mock(
    "@workadventure/messages",
    () =>
        new Proxy(
            {},
            {
                get: (_target, name) =>
                    name === "then" ? undefined : new Proxy(function () {}, { get: () => undefined }),
            }
        )
);

vi.mock("../../../../../i18n/i18n-svelte", async () => {
    const { readable: store } = await import("svelte/store");
    const { i18nObject } = await import("../../../../../i18n/i18n-util");
    const { loadAllLocales } = await import("../../../../../i18n/i18n-util.sync");
    loadAllLocales();
    return { default: store(i18nObject("en-US")), locale: store("en-US") };
});
vi.mock("../../../../Connection/ConnectionManager", () => ({
    connectionManager: { applications: [], youtubeToolActivated: true },
}));
vi.mock("../../../LinkPreview/openChatLinkHere", () => ({ openChatLinkHere: vi.fn() }));
vi.mock("../../../LinkPreview/LinkPreview.svelte", async () => ({
    default: (await import("./LinkPreviewProbe.svelte")).default,
}));
vi.mock("../../../Connection/Proximity/ProximityChatRoom", () => ({ ProximityChatMessage: class {} }));
vi.mock("../../../../FileViewer/openFileViewer", () => ({ openFileViewer: vi.fn() }));
vi.mock("../../../../Stores/CoWebsiteStore", async () => {
    const { writable: store } = await import("svelte/store");
    return new Proxy({}, { has: () => true, get: (_target, name) => (name === "then" ? undefined : store(undefined)) });
});
vi.mock("../../../../WebRtc/CoWebsite/ArtifactCoWebsite", () => ({ ArtifactCoWebsite: class {} }));
vi.mock("../../../../WebRtc/CoWebsite/SimpleCoWebsite", () => ({ SimpleCoWebsite: class {} }));
vi.mock("../../../Stores/ChatStore", () => ({
    selectedChatMessageToEdit: writable(null),
    selectedChatMessageToReply: writable(null),
}));
vi.mock("../../../Stores/ChatUserWokaStore", () => ({
    PERSON_COLOUR_CONTEXT: "c",
    WOKA_BY_CHAT_ID_CONTEXT: "w",
    personPicture: () => undefined,
}));
vi.mock("../../TopRow/TopRowAvatar.svelte", async () => ({ default: (await import("./BlankStub.svelte")).default }));
vi.mock("../MessageOptions.svelte", async () => ({ default: (await import("./BlankStub.svelte")).default }));
vi.mock("../MessageActions/MessageActionMenu.svelte", async () => ({
    default: (await import("./BlankStub.svelte")).default,
}));
vi.mock("../MessageActions/QuotedMessage.svelte", async () => ({
    default: (await import("./BlankStub.svelte")).default,
}));
vi.mock("../MessageActions/messageGestures", () => ({ messageGestures: () => ({ destroy: () => undefined }) }));
vi.mock("../MessageActions/availableActions", () => ({
    availableActions: () => readable([]),
    hasAnyAction: () => false,
    replyTo: vi.fn(),
}));
vi.mock("../Details/Pins", () => ({ flashMessage: vi.fn() }));
vi.mock("../DrawnMessages", () => ({ drawEveryHeldMessage: vi.fn() }));
vi.mock("../../../../Artifacts/artifactCard", () => ({ readArtifactLine: () => undefined }));
vi.mock("../../../../Artifacts/ArtifactCardView.svelte", async () => ({
    default: (await import("./BlankStub.svelte")).default,
}));
vi.mock("../../../Bots/BotRoomCard.svelte", async () => ({ default: (await import("./BlankStub.svelte")).default }));
vi.mock("../../../Bots/BotStepsLine.svelte", async () => ({ default: (await import("./BlankStub.svelte")).default }));
// These messages are ordinary reply cards with no friend notice or live Matrix connection.
vi.mock("../../../Bricks/Friends/FriendNote", () => ({ friendNote: () => undefined }));
vi.mock("../../../Bricks/Friends/FriendCard.svelte", async () => ({
    default: (await import("./BlankStub.svelte")).default,
}));
// A Brick's job card and "Worked with" link have their own tests (BrickWorkScreens.test.ts)
vi.mock("../../../Bricks/BrickWorkCard.svelte", async () => ({
    default: (await import("./BlankStub.svelte")).default,
}));
vi.mock("../../../Bricks/BrickWorkedWith.svelte", async () => ({
    default: (await import("./BlankStub.svelte")).default,
}));
vi.mock("../../Bots/SpokenReplyControl.svelte", async () => ({
    default: (await import("./BlankStub.svelte")).default,
}));

import type { ChatMessage } from "../../../Connection/ChatConnection";
import { botApiService } from "../../../../external-modules/bots/services/BotApiService";
import Message from "../Message.svelte";

const built = buildReplyBlocks([{ text: "Three warm lamps." }, { card: lampShortlist }, { text: "Compare them?" }]);
if (!built.ok) throw new Error("fixture does not build");
const reply = built.reply;

function messageWith(options: { body?: string; cards?: boolean; deleted?: boolean; modified?: boolean } = {}) {
    const body = options.body ?? reply.body;
    const read = parseReplyBlocks(reply.body, reply.blocks);
    const isDeleted = writable(options.deleted === true);
    const isModified = writable(options.modified === true);
    const content = writable({ body, url: undefined, urls: undefined, filename: undefined, fileNames: undefined });
    const message = {
        id: "$m1",
        sender: { chatId: "@bot_1:matrix.test", username: "Brick", isBot: true },
        content,
        isMyMessage: false,
        isQuotedMessage: false,
        date: new Date(0),
        quotedMessage: undefined,
        type: "text",
        reactions: { subscribe: readable(new Map()).subscribe, entries: () => [], values: () => [] },
        isDeleted,
        isModified,
        replyCards: options.cards === false ? undefined : read,
        wordsOutsideCards: options.cards === false ? undefined : wordsOutsideCards(body, reply.blocks),
        brickDirect: true,
        roomLink: undefined,
    } as unknown as ChatMessage;
    return { message, isDeleted, isModified, content };
}

function carry(body: string, blocks: unknown) {
    const { message } = messageWith({ body });
    const read = parseReplyBlocks(body, blocks);
    Object.assign(message, {
        replyCards: read.hasCards ? read : undefined,
        wordsOutsideCards: wordsOutsideCards(body, blocks),
    });
    return message;
}

const setEnv = () => {
    (window as unknown as { env?: unknown }).env = { MATRIX_DOMAIN: "matrix.test" };
};

describe("a Brick's reply with cards, in a message", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void } | undefined;

    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
        (window as unknown as { env?: unknown }).env = undefined;
    });

    const draw = (message: ChatMessage) => {
        shown = new Message({ target, props: { message } });
    };
    const card = () => target.querySelector('[data-testid="replyCardShortlist"]');
    /** The link the preview would draw, from the words it was given. */
    const previewed = () =>
        previewedLinkOf(target.querySelector('[data-testid="linkPreviewProbe"]')?.getAttribute("data-body") ?? "");
    const toggle = () => target.querySelector<HTMLButtonElement>(".show-as-text");

    it("draws the card between its words with Show as text under it", async () => {
        setEnv();
        draw(messageWith().message);
        await tick();
        expect(card()).not.toBeNull();
        expect(toggle()?.textContent?.trim()).toBe("Show as text");
    });

    it("gives the preview nothing to draw from a card's own links, which are sent without one", () => {
        expect(reply.body).toContain("<https://lumo-store.example/fold>");
        expect(previewedLinkOf(reply.body)).toBeUndefined();
    });

    it("draws no preview of a card's own link in a reply sent with bare destinations", async () => {
        setEnv();
        const body = reply.body.replace(/<(https:\/\/[^\s>]+)>/g, "$1");
        const blocks = JSON.parse(JSON.stringify(reply.blocks).replace(/<(https:\/\/[^\s>\\"]+)>/g, "$1")) as unknown;
        const message = carry(body, blocks);
        expect(previewedLinkOf(body)).toBe("https://lumo-store.example/fold");
        draw(message);
        await tick();
        expect(card()).not.toBeNull();
        expect(previewed()).toBeUndefined();
    });

    it("keeps the link preview when the first link is in the words", async () => {
        setEnv();
        const guide = buildReplyBlocks([{ text: "Read https://guide.example/lamps first." }, { card: lampShortlist }]);
        if (!guide.ok) throw new Error("does not build");
        const message = carry(guide.reply.body, guide.reply.blocks);
        draw(message);
        await tick();
        expect(card()).not.toBeNull();
        expect(previewed()).toBe("https://guide.example/lamps");
    });

    it("draws no preview of a site named in a card's title, which the words send without one", async () => {
        setEnv();
        const titled = buildReplyBlocks([
            { card: { ...(lampShortlist as ShortlistCard), title: "Lamps at shop.com" } },
        ]);
        if (!titled.ok) throw new Error("does not build");
        expect(previewedLinkOf(titled.reply.body)).toBeUndefined();
        draw(carry(titled.reply.body, titled.reply.blocks));
        await tick();
        expect(card()).not.toBeNull();
        expect(previewed()).toBeUndefined();
    });

    it("draws no preview of a card's words that show as text, in a reply already in a chat", async () => {
        setEnv();
        const body = reply.body.replace(/<(https:\/\/[^\s>]+)>/g, "$1");
        const blocks = JSON.parse(
            JSON.stringify(reply.blocks).replace(/<(https:\/\/[^\s>\\"]+)>/g, "$1")
        ) as ReplyBlocks;
        const broken = {
            ...blocks,
            segments: blocks.segments.map((segment) =>
                segment.card ? { text: segment.text, card: { kind: "unknown" } } : segment
            ),
        };
        expect(previewedLinkOf(body)).toBe("https://lumo-store.example/fold");
        draw(carry(body, broken));
        await tick();
        expect(card()).toBeNull();
        expect(target.textContent).toContain("Lumo Fold Lamp");
        expect(previewed()).toBeUndefined();
    });

    it("offers no Show as text where the cards cannot be drawn (a quoted message, or one inside a reply)", async () => {
        setEnv();
        const quoted = messageWith().message;
        (quoted as unknown as { isQuotedMessage: boolean }).isQuotedMessage = true;
        draw(quoted);
        await tick();
        expect(card()).toBeNull();
        expect(toggle()).toBeNull();
        shown?.$destroy();
        shown = new Message({ target, props: { message: messageWith().message, replyDepth: 1 } });
        await tick();
        expect(card()).toBeNull();
        expect(toggle()).toBeNull();
    });

    it("turns one reply into its words and back with Show as text / Show cards", async () => {
        setEnv();
        draw(messageWith().message);
        await tick();
        toggle()?.click();
        await tick();
        expect(card()).toBeNull();
        expect(target.textContent).toContain("Lumo Fold Lamp");
        expect(toggle()?.textContent?.trim()).toBe("Show cards");
        toggle()?.click();
        await tick();
        expect(card()).not.toBeNull();
    });

    it("gives way to plain words when the message is edited or when its words are no longer the cards' words", async () => {
        setEnv();
        const { message, isModified, content } = messageWith();
        draw(message);
        await tick();
        expect(card()).not.toBeNull();
        isModified.set(true);
        await tick();
        expect(card()).toBeNull();
        expect(toggle()).toBeNull();
        isModified.set(false);
        await tick();
        expect(card()).not.toBeNull();
        content.update((value) => ({ ...value, body: `${value.body} (changed)` }));
        await tick();
        expect(card()).toBeNull();
    });

    it("draws no card for a deleted message", async () => {
        setEnv();
        draw(messageWith({ deleted: true }).message);
        await tick();
        expect(card()).toBeNull();
    });

    it("draws no card for a message without cards", async () => {
        setEnv();
        draw(messageWith({ cards: false }).message);
        await tick();
        expect(card()).toBeNull();
        expect(toggle()).toBeNull();
    });
});

describe("a room link as the whole message", () => {
    const room = `${window.location.origin}/@/u/w/diwaniya`;
    let target: HTMLElement;
    let shown: { $destroy: () => void } | undefined;

    beforeEach(() => {
        setEnv();
        vi.spyOn(botApiService, "adminOrigin", "get").mockReturnValue("https://orbit.example");
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        shown?.$destroy();
        target.remove();
        vi.restoreAllMocks();
        (window as unknown as { env?: unknown }).env = undefined;
    });

    const bubble = (body: string, more: object = {}, mine = true) => {
        const { message } = messageWith({ body, cards: false });
        Object.assign(message, { isMyMessage: mine, brickDirect: false, ...more });
        shown = new Message({ target, props: { message } });
        return target.querySelector(mine ? ".message.u-bubble-mine" : ".message.bg-contrast");
    };

    it("is its card with no bubble behind it, whoever sent it", () => {
        expect(bubble(room)).toBeNull();
        expect(target.querySelector('[data-testid="linkPreviewProbe"]')).not.toBeNull();
        shown?.$destroy();
        expect(bubble(room, {}, false)).toBeNull();
    });

    it("keeps the bubble with words around it, under a quote, and for any other link", () => {
        expect(bubble(`Come here ${room}`)).not.toBeNull();
        shown?.$destroy();
        expect(bubble(room, { quotedMessage: { id: "$q" } })).not.toBeNull();
        shown?.$destroy();
        expect(bubble("https://elsewhere.example/@/u/w/diwaniya")).not.toBeNull();
    });
});
