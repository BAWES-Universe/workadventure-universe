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
const recorder = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("../../../VoiceNote/VoiceNoteRecorder", () => ({
    startVoiceNoteRecording: recorder.start,
    makeVoiceNoteContext: vi.fn(),
}));
vi.mock("../../../Connection/Matrix/MatrixMedia", () => ({ holdMatrixMedia: vi.fn() }));
vi.mock("../../../Connection/Matrix/MatrixChatUser", () => ({ chatUserFactory: () => undefined }));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import { i18nObject } from "../../../../../i18n/i18n-util";
import { carryUnsentOf, leaveUnsent } from "../../../Stores/CarriedAttachments";
import { UploadFailure } from "../UploadFailure";
import MessageInputBar from "../MessageInputBar.svelte";
import { GuestBrickChatRoom, type GuestBrickDeps } from "../../../Bricks/GuestBrickChatRoom";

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

    /** The Brick for guests with an upload the test fails when it chooses to. */
    const guestRoom = () => {
        const failing: Array<() => void> = [];
        const room = new GuestBrickChatRoom({
            ll: readable(i18nObject("en-US")),
            guestId: () => "4f1d2c3b-aaaa-4bbb-8ccc-0123456789ab",
            roomUrl: () => "/@/a/b/c",
            ask: () => Promise.reject(new Error("no answer")),
            readSaved: () => null,
            save: () => undefined,
            drop: () => undefined,
            now: () => 1,
            newTurnId: () => "turn",
            keepMs: 1000,
            upload: () =>
                new Promise((_resolve, reject) => {
                    failing.push(() => reject(new UploadFailure("tooBig")));
                }),
        } satisfies GuestBrickDeps);
        const open = () => {
            const target = document.createElement("div");
            document.body.appendChild(target);
            return { target, box: new MessageInputBar({ target, props: { room } }) };
        };
        return { room, open, failing };
    };
    const press = async (target: HTMLElement, id: string) => {
        const button = await vi.waitFor(() => {
            const found = target.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
            expect(found).not.toBeNull();
            return found as HTMLButtonElement;
        });
        button.click();
    };

    it.each(["already open", "opened later"])(
        "brings a file whose upload failed after the screen left into the next box, %s",
        async (when) => {
            vi.stubGlobal(
                "DataTransfer",
                class {
                    files: File[] = [];
                    items = { add: (file: File) => this.files.push(file) };
                }
            );
            vi.spyOn(console, "error").mockImplementation(() => {});
            const { room, open, failing } = guestRoom();
            const first = open();
            first.box.handleFiles(
                new CustomEvent("files", { detail: [new File(["x"], "notes.txt")] as unknown as FileList })
            );
            await press(first.target, "sendMessageButton");
            await vi.waitFor(() => expect(room.uploading).toBe(true));
            const held = vi.fn();
            carryUnsentOf(room.id, held);
            first.box.$destroy();
            first.target.remove();
            expect(held).not.toHaveBeenCalled();

            const early = when === "already open" ? open() : undefined;
            failing[0]();
            await vi.waitFor(() => expect(held).toHaveBeenCalledOnce());
            const next = early ?? open();
            await vi.waitFor(() => expect(next.target.textContent).toContain("notes.txt"));
            expect(next.target.textContent).toContain("1 file wasn't sent.");
            next.box.$destroy();
            vi.unstubAllGlobals();
        }
    );

    it("puts a voice note whose upload failed after the screen left back in the next box's recorder", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        URL.createObjectURL = () => "blob:note";
        URL.revokeObjectURL = () => undefined;
        const { room, open, failing } = guestRoom();
        // A note ready to send in the first screen's recorder
        carryUnsentOf(room.id);
        leaveUnsent(
            room.id,
            []
        )?.({
            files: [],
            note: { file: new File(["a"], "Voice message.m4a"), details: { duration: 2, waveform: [0.5] } },
        });
        const first = open();
        await press(first.target, "voiceSendButton");
        await vi.waitFor(() => expect(room.uploading).toBe(true));
        carryUnsentOf(room.id);
        first.box.$destroy();
        first.target.remove();

        const next = open();
        failing[0]();
        await vi.waitFor(() => expect(next.target.querySelector('[data-testid="voiceSendButton"]')).not.toBeNull());
        expect(next.target.textContent).toContain("The voice note wasn't sent.");
        next.box.$destroy();
    });

    it.each(["waiting to be sent", "still being recorded"])(
        "brings a voice note %s into the next box's recorder",
        async (when) => {
            const note = { file: new File(["a"], "Voice message.m4a"), details: { duration: 2, waveform: [0.5] } };
            vi.stubGlobal("MediaRecorder", Object.assign(class {}, { isTypeSupported: () => true }));
            Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {} });
            URL.createObjectURL = () => "blob:note";
            URL.revokeObjectURL = () => undefined;
            HTMLMediaElement.prototype.pause = () => undefined;
            const stop = vi.fn(() => Promise.resolve(note));
            recorder.start.mockResolvedValue({ level: () => 0, cancel: vi.fn(), stop });
            // The mic shows once the uploader says it is set up
            vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ cdnConfigured: true })));
            const { room, open } = guestRoom();

            if (when === "waiting to be sent") {
                carryUnsentOf(room.id);
                leaveUnsent(room.id, [])?.({ files: [], note });
            }
            const first = open();
            if (when === "still being recorded") await press(first.target, "voiceRecordButton");
            const shown = when === "still being recorded" ? "voiceRecording" : "voiceReview";
            await vi.waitFor(() => expect(first.target.querySelector(`[data-testid="${shown}"]`)).not.toBeNull());

            const held = vi.fn();
            carryUnsentOf(room.id, held);
            first.box.$destroy();
            first.target.remove();
            // Said at once, so the chat opens over the map for a note alone
            expect(held).toHaveBeenCalledOnce();
            expect(stop).toHaveBeenCalledTimes(when === "still being recorded" ? 1 : 0);

            const next = open();
            await vi.waitFor(() => expect(next.target.querySelector('[data-testid="voiceReview"]')).not.toBeNull());
            expect(next.target.textContent).not.toContain("wasn't sent");
            next.box.$destroy();
            vi.unstubAllGlobals();
        }
    );

    it("says nothing was held when the box is empty", () => {
        const first = show();
        const held = vi.fn();
        carryUnsentOf(room.id, held);
        first.box.$destroy();
        expect(held).not.toHaveBeenCalled();
    });
});
