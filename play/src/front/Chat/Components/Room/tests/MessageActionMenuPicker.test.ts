import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable } from "svelte/store";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
vi.mock("../../../LinkPreview/openChatLinkHere", () => ({ openChatLinkHere: vi.fn() }));
vi.mock("../../../LinkPreview/ChatLinkKind", () => ({ classifyChatLink: () => ({ kind: "web" }) }));
vi.mock("../Details/Pins", () => ({ pinActionOf: () => readable(undefined), runPinAction: vi.fn() }));
vi.mock("../../../Stores/ChatStore", async () => {
    const { writable } = await import("svelte/store");
    return { selectedChatMessageToEdit: writable(null), selectedChatMessageToReply: writable(null) };
});
vi.mock("../../../../Stores/NotificationStore", () => ({ notificationPlayingStore: { playNotification: vi.fn() } }));
vi.mock("../../../Stores/CopiedPillStore", () => ({ showCopiedPill: vi.fn() }));
vi.mock("../../../../Utils/svelte-floatingui-show", () => ({ showFloatingUi: vi.fn(() => vi.fn()) }));
vi.mock("../../../../Components/EmoteMenu/LazyEmote.svelte", () => ({ default: {} }));
vi.mock("../MessageActions/saveFiles", () => ({ saveFiles: vi.fn(), prepareFiles: vi.fn() }));
vi.mock("../../../../Artifacts/ArtifactApi", () => ({ artifactLink: (id: string) => id }));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import type { ChatMessage } from "../../../Connection/ChatConnection";
import { showFloatingUi } from "../../../../Utils/svelte-floatingui-show";
import MessageActionMenu from "../MessageActions/MessageActionMenu.svelte";

const message = {
    id: "m1",
    type: "text",
    isMyMessage: true,
    content: readable({ body: "hello", url: undefined, urls: undefined, filename: undefined, fileNames: undefined }),
    canReact: readable(true),
    canReply: readable(true),
    canDelete: readable(false),
} as unknown as ChatMessage;

describe("The emoji panel opened from the press-and-hold menu", () => {
    let menu: MessageActionMenu | undefined;
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        menu?.$destroy();
        menu = undefined;
        document.body.innerHTML = "";
        vi.clearAllMocks();
    });

    const frames = (count: number): Promise<void> =>
        new Promise((resolve) => {
            const next = (left: number) => {
                if (left === 0) resolve();
                else requestAnimationFrame(() => next(left - 1));
            };
            next(count);
        });

    async function pressMoreReactions() {
        const anchor = document.createElement("div");
        const target = document.createElement("div");
        document.body.append(anchor, target);
        const onClose = vi.fn();
        menu = new MessageActionMenu({ target, props: { message, anchor, onClose } });
        await tick();
        document.querySelector<HTMLElement>('[data-testid="moreReactionsButton"]')?.click();
        expect(onClose).toHaveBeenCalled();
        return { anchor, target };
    }

    it("waits until the menu has left the page, so the panel does not jump as the message drops back", async () => {
        const { anchor, target } = await pressMoreReactions();
        // The menu is still fading out: it is still on the page
        await frames(3);
        expect(showFloatingUi).not.toHaveBeenCalled();

        target.remove();
        await frames(2);
        expect(showFloatingUi).toHaveBeenCalledTimes(1);
        expect(vi.mocked(showFloatingUi).mock.calls[0][0]).toBe(anchor);
    });

    it("is not opened when the message left the page meanwhile", async () => {
        const { anchor, target } = await pressMoreReactions();
        anchor.remove();
        target.remove();
        await frames(2);
        expect(showFloatingUi).not.toHaveBeenCalled();
    });
});
