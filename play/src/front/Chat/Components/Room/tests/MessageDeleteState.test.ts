import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable, writable } from "svelte/store";
import { MapStore } from "@workadventure/store-utils";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
vi.mock("../../../LinkPreview/openChatLinkHere", () => ({ openChatLinkHere: vi.fn() }));
vi.mock("../Details/Pins", () => ({
    pinActionOf: () => readable(undefined),
    runPinAction: vi.fn(),
    flashMessage: vi.fn(),
}));
vi.mock("../../../Stores/ChatStore", async (importOriginal) => {
    const { writable: store } = await import("svelte/store");
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, selectedChatMessageToEdit: store(null), selectedChatMessageToReply: store(null) };
});
// The game itself is not started here
vi.mock("../../../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../../../Stores/NotificationStore", () => ({ notificationPlayingStore: { playNotification: vi.fn() } }));
vi.mock("../../../Stores/CopiedPillStore", () => ({ showCopiedPill: vi.fn() }));
vi.mock("../../../../Utils/svelte-floatingui-show", () => ({ showFloatingUi: vi.fn() }));
vi.mock("../../../../Components/EmoteMenu/LazyEmote.svelte", () => ({ default: {} }));
vi.mock("../MessageActions/saveFiles", () => ({ saveFiles: vi.fn(), prepareFiles: vi.fn() }));
// Only a browser can build a call connection: nothing here makes one
vi.mock("@workadventure/simple-peer", () => ({ default: class {} }));
vi.mock("../../../Connection/Proximity/ProximityChatRoom", () => ({ ProximityChatMessage: class {} }));
vi.mock("../../../../Artifacts/ArtifactApi", () => ({
    artifactLink: (id: string) => `https://orbit.test/a/${id}`,
}));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import type { ChatMessage, DeleteState } from "../../../Connection/ChatConnection";
import Message from "../Message.svelte";

beforeAll(() => {
    loadLocale("en-US");
    setLocale("en-US");
});

function message(deleteState: DeleteState | undefined, extra: Partial<ChatMessage> & { deleted?: boolean } = {}) {
    const { deleted, ...rest } = extra;
    const remove = vi.fn();
    const chatMessage = {
        id: "$m1",
        sender: undefined,
        content: writable({
            body: "Here is the budget",
            url: undefined,
            urls: undefined,
            filename: undefined,
            fileNames: undefined,
        }),
        isMyMessage: true,
        isQuotedMessage: false,
        date: new Date(2026, 11, 10, 16, 3),
        quotedMessage: undefined,
        type: "text",
        reactions: new MapStore(),
        remove,
        edit: () => Promise.resolve(),
        isDeleted: readable(deleted ?? false),
        isModified: readable(false),
        addReaction: () => Promise.resolve(),
        canDelete: readable(true),
        canReact: readable(true),
        canReply: readable(true),
        deleteState: readable(deleteState),
        ...rest,
    } as unknown as ChatMessage;
    return { chatMessage, remove };
}

describe("the look of a delete that is on its way or did not go through", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void } | undefined;

    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target?.remove();
    });

    async function show(chatMessage: ChatMessage) {
        target = document.createElement("div");
        document.body.appendChild(target);
        shown = new Message({ target, props: { message: chatMessage } });
        await tick();
    }
    const text = () => (target.textContent ?? "").replace(/\s+/g, " ").trim();

    it("shows Deleting… in place of the message while a single message is being deleted", async () => {
        await show(message({ kind: "deleting", done: 0, total: 1 }, { deleted: true }).chatMessage);
        const line = target.querySelector("[data-testid=messageDeleting]");
        expect(line?.textContent?.trim()).toBe("Deleting…");
        expect(line?.getAttribute("aria-live")).toBe("polite");
        expect(text()).not.toContain("Here is the budget");
        expect(text()).not.toContain("Message deleted");
    });

    it("counts the files of a gallery that went", async () => {
        await show(message({ kind: "deleting", done: 4, total: 6 }, { deleted: true }).chatMessage);
        expect(target.querySelector("[data-testid=messageDeleting]")?.textContent?.trim()).toBe("Deleting… 4 of 6");
    });

    it("says Message deleted once the delete is over", async () => {
        await show(message(undefined, { deleted: true }).chatMessage);
        expect(target.querySelector("[data-testid=messageDeleting]")).toBeNull();
        expect(text()).toContain("Message deleted");
    });

    it("shows the message again with Couldn't delete and a Try again button that deletes again", async () => {
        const { chatMessage, remove } = message({ kind: "failed", failed: 1, total: 1 });
        await show(chatMessage);
        expect(text()).toContain("Here is the budget");
        const note = target.querySelector("[data-testid=messageDeleteFailed]");
        expect(note?.textContent?.replace(/\s+/g, " ").trim()).toBe(
            "Couldn't delete. It's still in the chat. Try again"
        );
        expect(note?.getAttribute("role")).toBe("status");
        const retry = target.querySelector<HTMLButtonElement>("[data-testid=messageDeleteRetry]");
        expect(retry?.tagName).toBe("BUTTON");
        retry?.click();
        expect(remove).toHaveBeenCalledTimes(1);
    });

    it("draws no failed look on a message that is deleted (a leftover state from before it went through)", async () => {
        await show(message({ kind: "failed", failed: 1, total: 1 }, { deleted: true }).chatMessage);
        expect(target.querySelector(".delete-failed")).toBeNull();
        expect(target.querySelector("[data-testid=messageDeleteFailed]")).toBeNull();
        expect(text()).toContain("Message deleted");
    });

    it("draws the failed look on a message that is back", async () => {
        await show(message({ kind: "failed", failed: 1, total: 1 }).chatMessage);
        expect(target.querySelector(".delete-failed")).not.toBeNull();
    });

    it("says how many of the files stayed when only some of a gallery went", async () => {
        await show(message({ kind: "failed", failed: 2, total: 6 }).chatMessage);
        expect(target.querySelector("[data-testid=messageDeleteFailed]")?.textContent).toContain(
            "Couldn't delete 2 of 6 files. They're still in the chat."
        );
    });

    it("shows nothing extra on a message nobody is deleting", async () => {
        await show(message(undefined).chatMessage);
        expect(target.querySelector("[data-testid=messageDeleting]")).toBeNull();
        expect(target.querySelector("[data-testid=messageDeleteFailed]")).toBeNull();
    });
});

describe("the line of a message that was not sent", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void } | undefined;

    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    function show(sending: boolean) {
        const unsent = { eventId: () => "$m1", retry: vi.fn(), discard: vi.fn() };
        const { chatMessage } = message(undefined, { unsent, sending: readable(sending) });
        target = document.createElement("div");
        document.body.appendChild(target);
        shown = new Message({ target, props: { message: chatMessage } });
        return unsent;
    }

    const find = (testId: string) => target.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

    it("says Not sent with Try again and Delete, and offers no action on the message", async () => {
        const unsent = show(false);
        await tick();
        const line = find("messageSendFailed");
        expect(line?.getAttribute("role")).toBe("status");
        expect(line?.textContent).toContain("Not sent.");
        expect(target.querySelector(".message")?.classList.contains("send-failed")).toBe(true);
        expect(find("messageHoverBar")).toBeNull();
        find("messageSendRetry")?.click();
        expect(unsent.retry).toHaveBeenCalledTimes(1);
        find("messageSendDelete")?.click();
        expect(unsent.discard).toHaveBeenCalledTimes(1);
    });

    it("is gone while it is being sent again, and the bubble is faded", async () => {
        show(true);
        await tick();
        expect(find("messageSendFailed")).toBeNull();
        expect(target.querySelector(".message")?.classList.contains("sending")).toBe(true);
    });
});

describe("a message of emojis alone", () => {
    async function bubble(body: string) {
        const target = document.body.appendChild(document.createElement("div"));
        const content = writable({ body, url: undefined, urls: undefined, filename: undefined, fileNames: undefined });
        const shown = new Message({ target, props: { message: message(undefined, { content }).chatMessage } });
        await tick();
        const has = target.querySelector(".u-bubble-mine") !== null;
        shown.$destroy();
        target.remove();
        return has;
    }

    it("has no bubble behind it", async () => {
        expect(await bubble("\u{1F600} \u{1F389}")).toBe(false);
    });

    it("keeps its bubble when it says anything more", async () => {
        expect(await bubble("well done \u{1F389}")).toBe(true);
    });
});
