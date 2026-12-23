import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readable } from "svelte/store";
import type { ChatRoom } from "../../../Connection/ChatConnection";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        MATRIX_ADMIN_USER: "admin",
        MATRIX_DOMAIN: "domain",
    };
});
// The tests run Svelte's server build, where onMount does nothing: the client build restores what was attached
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../Services/DraftMessageService", () => ({
    draftMessageService: { loadDraft: () => Promise.resolve(undefined), saveDraft: vi.fn() },
}));
vi.mock("../../../../Phaser/Game/GameManager", () => ({
    gameManager: { currentMapRoom: { isChatEnabled: true, isChatUploadEnabled: true }, chatConnection: {} },
}));
vi.mock("../../../../Phaser/Entity/CharacterLayerManager", () => ({ CharacterLayerManager: {} }));
vi.mock("../../../../Rules/StatusRules/statusChangerFunctions", () => ({}));
vi.mock("../../../../Phaser/Game/UI/UIWebsiteManager", () => ({ uiWebsiteManager: {} }));
vi.mock("../../../../external-modules/bots/index", () => ({ openBotPage: vi.fn() }));
vi.mock("../../../Connection/Matrix/MatrixMedia", () => ({ holdMatrixMedia: vi.fn() }));
vi.mock("../../../Connection/Matrix/MatrixChatUser", () => ({ chatUserFactory: () => undefined }));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import { carryUnsentOf } from "../../../Stores/CarriedAttachments";
import MessageInputBar from "../MessageInputBar.svelte";

const room = { id: "!a:chat", typingMembers: readable([]), messages: readable([]) } as unknown as ChatRoom;

describe("files attached and not sent", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        document.body.innerHTML = "";
    });

    const show = () => {
        const target = document.createElement("div");
        document.body.appendChild(target);
        return { target, box: new MessageInputBar({ target, props: { room } }) };
    };
    const attach = async () => {
        const first = show();
        first.box.handleFiles(
            new CustomEvent("files", { detail: [new File(["x"], "notes.txt")] as unknown as FileList })
        );
        await vi.waitFor(() => expect(first.target.textContent).toContain("notes.txt"));
        return first;
    };

    it("are in the chat's next message box when the screen left for the map", async () => {
        const first = await attach();
        carryUnsentOf(room.id);
        first.box.$destroy();
        first.target.remove();

        const next = show();
        await vi.waitFor(() => expect(next.target.textContent).toContain("notes.txt"));
        next.box.$destroy();
    });

    it("go with the box when the chat is simply closed", async () => {
        const first = await attach();
        first.box.$destroy();
        first.target.remove();

        const next = show();
        await new Promise((resolve) => {
            setTimeout(resolve, 20);
        });
        expect(next.target.textContent).not.toContain("notes.txt");
        next.box.$destroy();
    });

    it("brings what was typed to the Brick for guests, which keeps no draft, and says the box held something", async () => {
        const guest = { ...room, id: "guest-brick" } as unknown as ChatRoom;
        const open = () => {
            const target = document.createElement("div");
            document.body.appendChild(target);
            return { target, box: new MessageInputBar({ target, props: { room: guest } }) };
        };
        const first = open();
        await first.box.putText("half a thought");
        const held = vi.fn();
        carryUnsentOf(guest.id, held);
        first.box.$destroy();
        first.target.remove();
        expect(held).toHaveBeenCalledOnce();

        const next = open();
        await vi.waitFor(() => expect(next.box.currentText()).toBe("half a thought"));
        next.box.$destroy();
    });

    it("says nothing was held when the box is empty", () => {
        const first = show();
        const held = vi.fn();
        carryUnsentOf(room.id, held);
        first.box.$destroy();
        expect(held).not.toHaveBeenCalled();
    });
});
