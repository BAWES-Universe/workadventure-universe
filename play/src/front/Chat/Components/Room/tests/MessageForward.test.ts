import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, readable } from "svelte/store";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
vi.mock("../../../LinkPreview/openChatLinkHere", () => ({ openChatLinkHere: vi.fn() }));
vi.mock("../../../LinkPreview/ChatLinkKind", () => ({ classifyChatLink: () => ({ kind: "web" }) }));
vi.mock("../Details/Pins", () => ({
    pinActionOf: () => readable(undefined),
    runPinAction: vi.fn(),
}));
vi.mock("../../../Stores/ChatStore", async () => {
    const { writable } = await import("svelte/store");
    return { selectedChatMessageToEdit: writable(null), selectedChatMessageToReply: writable(null) };
});
vi.mock("../../../../Stores/NotificationStore", () => ({ notificationPlayingStore: { playNotification: vi.fn() } }));
vi.mock("../../../Stores/CopiedPillStore", () => ({ showCopiedPill: vi.fn() }));
vi.mock("../../../../Utils/svelte-floatingui-show", () => ({ showFloatingUi: vi.fn() }));
vi.mock("../../../../Components/EmoteMenu/LazyEmote.svelte", () => ({ default: {} }));
vi.mock("../MessageActions/saveFiles", () => ({ saveFiles: vi.fn(), prepareFiles: vi.fn() }));
vi.mock("../../../../Artifacts/ArtifactApi", () => ({
    artifactLink: (id: string) => `https://orbit.test/a/${id}`,
}));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import type { ChatMessage, ChatMessageContent, ChatMessageType } from "../../../Connection/ChatConnection";
import { closeForward, forwardRequest } from "../../../Forward/forwardStore";
import MessageActionMenu from "../MessageActions/MessageActionMenu.svelte";
import MessageMoreMenu from "../MessageActions/MessageMoreMenu.svelte";
import MessageOptions from "../MessageOptions.svelte";
import { showFloatingUi } from "../../../../Utils/svelte-floatingui-show";
import MessageForwarded from "../Message/MessageForwarded.svelte";
import { closeSendTo, sendToRequest } from "../../../../Artifacts/sendToStore";
import { forgetLaterAddress, laterAddress, resolveFileAddress } from "../../../../FileViewer/laterFiles";
import { availableActions, forwardMessage, hasAnyAction, sendFileTo } from "../MessageActions/availableActions";

function content(partial: Partial<ChatMessageContent>): ChatMessageContent {
    return { body: "", url: undefined, urls: undefined, filename: undefined, fileNames: undefined, ...partial };
}

function message(
    type: ChatMessageType,
    body: Partial<ChatMessageContent>,
    extra: Partial<ChatMessage> & { mine?: boolean } = {}
): ChatMessage {
    const { mine, ...rest } = extra;
    return {
        id: "m1",
        type,
        isMyMessage: mine ?? false,
        content: readable(content(body)),
        canReact: readable(true),
        canReply: readable(true),
        canDelete: readable(false),
        forwardable: true,
        ...rest,
    } as unknown as ChatMessage;
}

const FILE = { body: "Calendar notes.md", url: "blob:notes", filename: "Calendar notes.md" };

describe("Forward on a message's menus", () => {
    let shown: { $destroy: () => void } | undefined;
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        closeForward();
        document.body.innerHTML = "";
        vi.restoreAllMocks();
    });

    const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    const rows = () => Array.from(document.querySelectorAll('[role="menuitem"]')).map((row) => row.textContent?.trim());

    function pressAndHoldMenu(chatMessage: ChatMessage) {
        const anchor = document.createElement("div");
        document.body.appendChild(anchor);
        shown = new MessageActionMenu({
            target: document.body,
            props: { message: chatMessage, anchor, onClose: vi.fn() },
        });
        return tick();
    }

    it("is right under Reply on the press-and-hold menu of words", async () => {
        await pressAndHoldMenu(message("text", { body: "Found 3 under 120 KD" }));
        expect(rows()).toEqual(["Reply", "Forward", "Copy text"]);
    });

    it("replaces the file card's Send to…: the same menu row, now Forward", async () => {
        await pressAndHoldMenu(message("file", FILE));
        expect(rows()).toEqual(["Reply", "Forward", "Save file"]);
        expect(q("menuSendToButton")).toBeNull();
    });

    it("opens the Forward sheet for the message, with its words, when pressed", async () => {
        await pressAndHoldMenu(message("text", { body: "Found 3 under 120 KD" }));
        q("menuForwardButton")?.click();
        await tick();
        expect(get(forwardRequest)?.material).toEqual({ kind: "text", words: "Found 3 under 120 KD", files: [] });
    });

    it("opens the sheet for a file card with its one file, copied only when Send is pressed", async () => {
        await pressAndHoldMenu(message("file", FILE));
        q("menuForwardButton")?.click();
        await tick();
        expect(get(forwardRequest)?.material).toEqual({
            kind: "files",
            words: "",
            files: [{ url: "blob:notes", name: "Calendar notes.md" }],
        });
    });

    it("keeps each pending forward and Send to tied to its original file across timeline replacement", async () => {
        const original = vi.fn(() => Promise.resolve("blob:original"));
        const replacement = vi.fn(() => Promise.resolve("blob:replacement"));
        const address = laterAddress("$file", original);
        const name = "tour.html";
        const fetch = vi.fn(() => Promise.resolve(new Response("tour")));
        vi.stubGlobal("fetch", fetch);
        try {
            forwardMessage(message("file", { body: name, deferred: { size: 6000000, address, load: vi.fn() } }));
            sendFileTo({ url: address, name });
            expect(original).not.toHaveBeenCalled();
            laterAddress("$file", replacement);
            forgetLaterAddress("$file", original);
            await expect(resolveFileAddress(address)).resolves.toBe("blob:replacement");
            forgetLaterAddress("$file", replacement);
            await expect(resolveFileAddress(address)).rejects.toThrow();
            await expect(get(forwardRequest)?.material.files[0].makeFile?.()).resolves.toMatchObject({ name });
            await expect(get(sendToRequest)?.makeFile()).resolves.toMatchObject({ name });
            expect(original).toHaveBeenCalledTimes(2);
            expect(replacement).toHaveBeenCalledTimes(1);
            expect(fetch).toHaveBeenCalledWith("blob:original", expect.anything());
        } finally {
            closeSendTo();
            closeForward();
            vi.unstubAllGlobals();
        }
        expect(get(sendToRequest)).toBeUndefined();
        expect(get(forwardRequest)).toBeUndefined();
    });

    it("is an arrow right after Reply on the desktop hover bar", async () => {
        shown = new MessageOptions({
            target: document.body,
            props: { message: message("text", { body: "hello" }), messageRef: document.createElement("div") },
        });
        await tick();
        const buttons = Array.from(document.querySelectorAll<HTMLElement>('[role="toolbar"] button')).map((button) =>
            button.getAttribute("data-testid")
        );
        expect(buttons.indexOf("forwardMessageButton")).toBe(buttons.indexOf("replyToMessageButton") + 1);
        const arrow = q("forwardMessageButton");
        expect(arrow?.getAttribute("aria-label")).toBe("Forward");
        expect(arrow?.getAttribute("title")).toBe("Forward");
        arrow?.click();
        await tick();
        expect(get(forwardRequest)?.material.words).toBe("hello");
    });

    it("moves into More when the bar has no room for its arrow, so the bar is never wider than it was", async () => {
        shown = new MessageOptions({
            target: document.body,
            props: {
                message: message("text", { body: "hello" }),
                messageRef: document.createElement("div"),
                forwardInBar: false,
            },
        });
        await tick();
        expect(q("forwardMessageButton")).toBeNull();
        expect(q("messageMoreButton")).not.toBeNull();
    });

    it("closes an open More menu when Forward moves between the bar and the menu, so the next opening has the right rows", async () => {
        const destroy = vi.fn();
        vi.mocked(showFloatingUi).mockReturnValue(destroy);
        shown = new MessageOptions({
            target: document.body,
            props: {
                message: message("text", { body: "hello" }, { mine: true }),
                messageRef: document.createElement("div"),
                forwardInBar: false,
            },
        });
        await tick();
        q("messageMoreButton")?.click();
        await tick();
        expect(showFloatingUi).toHaveBeenCalledTimes(1);
        expect(vi.mocked(showFloatingUi).mock.calls[0][2]).toMatchObject({ withForward: true });
        expect(destroy).not.toHaveBeenCalled();
        // The chat gets wider: Forward is an arrow in the bar again, and More must not stay open without it
        (shown as unknown as MessageOptions).$set({ forwardInBar: true });
        await tick();
        expect(destroy).toHaveBeenCalledTimes(1);
    });

    it("gives the keyboard focus to the More button when the menu it was in is closed, and leaves focus alone otherwise", async () => {
        vi.mocked(showFloatingUi).mockReturnValue(vi.fn());
        shown = new MessageOptions({
            target: document.body,
            props: {
                message: message("text", { body: "hello" }, { mine: true }),
                messageRef: document.createElement("div"),
                forwardInBar: false,
            },
        });
        await tick();
        q("messageMoreButton")?.click();
        await tick();
        const menu = document.createElement("div");
        menu.className = "more-menu";
        const row = document.createElement("button");
        menu.append(row);
        document.body.append(menu);
        row.focus();
        (shown as unknown as MessageOptions).$set({ forwardInBar: true });
        await tick();
        await tick();
        expect(document.activeElement).toBe(q("messageMoreButton"));

        // Focus somewhere else stays where it is
        q("messageMoreButton")?.click();
        await tick();
        const other = document.createElement("input");
        document.body.append(other);
        other.focus();
        (shown as unknown as MessageOptions).$set({ forwardInBar: false });
        await tick();
        expect(document.activeElement).toBe(other);
    });

    it("gives the keyboard focus to Forward when More goes away with Forward's move, as for a file with no other row", async () => {
        vi.mocked(showFloatingUi).mockReturnValue(vi.fn());
        shown = new MessageOptions({
            target: document.body,
            props: {
                message: message("file", FILE),
                messageRef: document.createElement("div"),
                forwardInBar: false,
            },
        });
        await tick();
        q("messageMoreButton")?.click();
        await tick();
        const menu = document.createElement("div");
        menu.className = "more-menu";
        const row = document.createElement("button");
        menu.append(row);
        document.body.append(menu);
        row.focus();
        (shown as unknown as MessageOptions).$set({ forwardInBar: true });
        await tick();
        await tick();
        expect(q("messageMoreButton")).toBeNull();
        expect(document.activeElement).toBe(q("forwardMessageButton"));
    });

    it("is the first row of More when asked, and opens the same sheet", async () => {
        shown = new MessageMoreMenu({
            target: document.body,
            props: {
                message: message("text", { body: "hello" }),
                trigger: document.createElement("button"),
                onClose: vi.fn(),
                withForward: true,
            },
        });
        await tick();
        expect(rows()[0]).toBe("Forward");
        q("moreForwardButton")?.click();
        await tick();
        expect(get(forwardRequest)?.material.words).toBe("hello");
    });

    it("is not on the More menu while the bar has its arrow", async () => {
        shown = new MessageMoreMenu({
            target: document.body,
            props: { message: message("file", FILE), trigger: document.createElement("button"), onClose: vi.fn() },
        });
        await tick();
        expect(rows()).not.toContain("Send to…");
        expect(rows()).not.toContain("Forward");
    });

    it("is offered on words, Brick replies, pictures, files, voice notes and a document card", () => {
        const offered = (chatMessage: ChatMessage) => get(availableActions(chatMessage)).forward;
        expect(offered(message("text", { body: "hello" }))).toBe(true);
        expect(offered(message("image", { body: "a.jpg", filename: "a.jpg", url: "blob:a" }))).toBe(true);
        expect(offered(message("file", FILE))).toBe(true);
        expect(offered(message("audio", { body: "Voice message", url: "blob:v", isVoice: true }))).toBe(true);
        expect(offered(message("gallery", { url: "https://x.test/a.jpg", urls: ["https://x.test/b.jpg"] }))).toBe(true);
        expect(
            offered(
                message("text", { body: "Here it is" }, {
                    artifact: { id: "d1", version: 1, title: "Plan", kind: "markdown", maker: undefined },
                } as Partial<ChatMessage>)
            )
        ).toBe(true);
    });

    it("is not offered on a step line, an App card, a notice or a message the chat marks as a control", () => {
        const offered = (chatMessage: ChatMessage) => get(availableActions(chatMessage)).forward;
        expect(
            offered(message("text", { body: "Looking things up…" }, { forwardable: false } as Partial<ChatMessage>))
        ).toBe(false);
        // A message the chat did not mark at all (a local card, a hello the game drew itself)
        expect(
            offered({ ...message("text", { body: "Say hi" }), forwardable: undefined } as unknown as ChatMessage)
        ).toBe(false);
    });

    it("is not offered where there is nothing yet to forward: a picture still loading, a message with no words", () => {
        const offered = (chatMessage: ChatMessage) => get(availableActions(chatMessage)).forward;
        expect(offered(message("image", { body: "a.jpg", filename: "a.jpg" }))).toBe(false);
        expect(offered(message("text", { body: "  " }))).toBe(false);
    });

    it("counts as an action, so a message with nothing else to offer still has its menu", () => {
        const base = {
            react: false,
            reply: false,
            copyText: undefined,
            files: [],
            code: undefined,
            edit: false,
            delete: false,
            pin: undefined,
        };
        expect(hasAnyAction({ ...base, forward: false })).toBe(false);
        expect(hasAnyAction({ ...base, forward: true })).toBe(true);
    });

    it("is not edited after: its words are a copy and the note is the person's own", () => {
        const mine = message("text", { body: "", forwarded: { note: "n", words: "w" } }, { mine: true });
        expect(get(availableActions(mine)).edit).toBe(false);
        expect(get(availableActions(message("text", { body: "hi" }, { mine: true }))).edit).toBe(true);
    });
});

describe("what marks a forwarded message", () => {
    let shown: { $destroy: () => void } | undefined;
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        document.body.innerHTML = "";
    });
    const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

    it("says Forwarded, and not who wrote it first", async () => {
        shown = new MessageForwarded({
            target: document.body,
            props: { forwarded: { note: "Draft a booking email", words: "Cheapest: Pegasus" }, part: "label" },
        });
        await tick();
        expect(q("forwardedLabel")?.textContent?.trim()).toBe("Forwarded");
        expect(document.body.textContent).not.toContain("Pegasus");
    });

    it("draws the forwarded words in their own block and the person's note under it", async () => {
        shown = new MessageForwarded({
            target: document.body,
            props: { forwarded: { note: "Draft a booking email", words: "Cheapest: **Pegasus**" }, part: "body" },
        });
        await tick();
        expect(q("forwardedWords")?.textContent).toContain("Cheapest: Pegasus");
        expect(q("forwardedWords")?.querySelector("strong")?.textContent).toBe("Pegasus");
        expect(q("forwardedNote")?.textContent).toContain("Draft a booking email");
        const block = q("forwardedWords");
        const note = q("forwardedNote");
        expect(block && note && block.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("draws no empty block when there is no note, or no words", async () => {
        shown = new MessageForwarded({
            target: document.body,
            props: { forwarded: { note: "", words: "Only words" }, part: "body" },
        });
        await tick();
        expect(q("forwardedNote")).toBeNull();
        shown.$destroy();
        document.body.replaceChildren();
        shown = new MessageForwarded({
            target: document.body,
            props: { forwarded: { note: "Only a note", words: "" }, part: "body" },
        });
        await tick();
        expect(q("forwardedWords")).toBeNull();
        expect(q("forwardedNote")?.textContent).toContain("Only a note");
    });

    it("does not run script that was forwarded inside the words", async () => {
        shown = new MessageForwarded({
            target: document.body,
            props: {
                forwarded: {
                    note: "",
                    words: '<img src=x onerror="window.__forwardedXss = 1"><script>window.__forwardedXss = 2</script>hi',
                },
                part: "body",
            },
        });
        await tick();
        expect(q("forwardedWords")?.querySelector("script")).toBeNull();
        expect(q("forwardedWords")?.querySelector("[onerror]")).toBeNull();
        expect((window as unknown as { __forwardedXss?: number }).__forwardedXss).toBeUndefined();
    });
});
