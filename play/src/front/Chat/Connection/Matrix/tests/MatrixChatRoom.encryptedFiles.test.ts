/**
 * A file sent in an encrypted chat is locked in the browser: the chat server gets bytes it cannot read, and not the name or the type.
 * A small stand-in for the chat server keeps what is uploaded, and the app's own download code opens it again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Room } from "matrix-js-sdk";

vi.mock("matrix-js-sdk", async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    class FakeTimelineWindow {
        load(): Promise<void> {
            return Promise.resolve();
        }
        canPaginate(): boolean {
            return false;
        }
        getEvents(): unknown[] {
            return [];
        }
    }
    return { ...actual, TimelineWindow: FakeTimelineWindow };
});

vi.mock("../../../Stores/ChatStore", async () => {
    const { writable } = await import("svelte/store");
    return {
        isAChatRoomIsVisible: () => true,
        navChat: writable("chat"),
        selectedChatMessageToReply: writable(null),
        botsChatIds: writable([]),
    };
});
vi.mock("../../../Stores/SelectRoomStore", async () => {
    const { writable } = await import("svelte/store");
    return { selectedRoomStore: writable(undefined) };
});
vi.mock("../../../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../../../Connection/LocalUserStore", () => ({ localUserStore: {} }));
vi.mock("../../../../Notification/MessageNotification", () => ({ MessageNotification: class {} }));
vi.mock("../../../../Notification/NotificationManager", () => ({ notificationManager: {} }));
vi.mock("../MatrixSecurity", () => ({
    matrixSecurity: { restoreRoomsMessages: () => Promise.resolve() },
}));
vi.mock("../MatrixChatRoomMember", () => ({ MatrixChatRoomMember: class {} }));
vi.mock("../MatrixChatMessage", () => ({ MatrixChatMessage: class {} }));
vi.mock("../MatrixChatMessageReaction", () => ({ MatrixChatMessageReaction: class {} }));

import { MatrixChatRoom } from "../MatrixChatRoom";
import { clearMatrixMedia, holdMatrixMedia } from "../MatrixMedia";

const WORDS = "made-up text for this test";
type Sent = Record<string, unknown> & { url?: string; file?: { url: string }; info: { mimetype?: string } };

describe("files in an encrypted chat", () => {
    let encrypted: boolean;
    let kept: Map<string, Blob>;
    let shown: Blob[];
    let timeline: unknown[];
    let sendMessage: ReturnType<typeof vi.fn>;
    let uploadContent: ReturnType<typeof vi.fn>;
    let client: Record<string, unknown>;

    function build(): MatrixChatRoom {
        const room = {
            roomId: "!locked:matrix.test",
            name: "Locked",
            myUserId: "@me:matrix.test",
            client,
            getUnreadNotificationCount: () => 0,
            getMyMembership: () => "join",
            getJoinedMemberCount: () => 2,
            getDMInviter: () => "@you:matrix.test",
            getMembers: () => [],
            getLiveTimeline: () => ({ getTimelineSet: () => ({}), getEvents: () => timeline }),
            hasEncryptionStateEvent: () => encrypted,
            decryptAllEvents: () => Promise.resolve(),
            getEventForTxnId: () => undefined,
            isSpaceRoom: () => false,
            getMxcAvatarUrl: () => undefined,
            getAvatarFallbackMember: () => undefined,
            getPendingEvents: () => [],
            on: () => {},
            off: () => {},
        } as unknown as Room;
        return new MatrixChatRoom(room, vi.fn() as never);
    }

    const textFile = (name = "Notes.txt") => new File([WORDS], name, { type: "text/plain" });
    const listOf = (...files: File[]) => files as unknown as FileList;
    const sent = () => sendMessage.mock.calls.map((call) => call[1] as Sent);
    const text = async (blob: Blob) => new TextDecoder().decode(await blob.arrayBuffer());

    /** Every message is locked, the server can read none of it, and the app opens it again as it was. */
    async function expectLocked(contents: Sent[], type?: string) {
        for (const content of contents) {
            expect(content.url).toBeUndefined();
            expect(content.info.mimetype).toBe(type);
            // eslint-disable-next-line no-await-in-loop
            expect(await text(kept.get(content.file?.url ?? "") as Blob)).not.toContain(WORDS);
            shown = [];
            // eslint-disable-next-line no-await-in-loop
            await holdMatrixMedia(client as never, content.url ?? content.file, content.info.mimetype).url;
            // eslint-disable-next-line no-await-in-loop
            expect(await text(shown[0])).toBe(WORDS);
        }
        for (const [, options] of uploadContent.mock.calls) {
            expect(options).toEqual({ includeFilename: false, type: "application/octet-stream" });
        }
    }

    beforeEach(() => {
        // The test page's files have no arrayBuffer(), as every browser we support has
        Blob.prototype.arrayBuffer = function (this: Blob) {
            return new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result as ArrayBuffer);
                reader.onerror = () => reject(reader.error ?? new Error("unreadable"));
                reader.readAsArrayBuffer(this);
            });
        };
        encrypted = true;
        kept = new Map();
        shown = [];
        timeline = [];
        sendMessage = vi.fn(() => Promise.resolve({ event_id: "$sent" }));
        uploadContent = vi.fn((blob: Blob) => {
            const url = `mxc://matrix.test/${kept.size}`;
            kept.set(url, blob);
            return Promise.resolve({ content_uri: url });
        });
        client = {
            getAccountData: () => undefined,
            getRoom: () => null,
            getUserId: () => "@me:matrix.test",
            getSafeUserId: () => "@me:matrix.test",
            getAccessToken: () => "token",
            mxcUrlToHttp: (url: string) => "https://" + url.slice(6),
            makeTxnId: () => "txn",
            uploadContent,
            sendMessage,
        };
        vi.stubGlobal(
            "fetch",
            vi.fn(async (address: string) => {
                if (address === "blob:forwarded")
                    return { ok: true, blob: () => Promise.resolve(new Blob([WORDS], { type: "text/plain" })) };
                const blob = kept.get(address.replace("https://", "mxc://"));
                return new Response(await blob?.arrayBuffer());
            })
        );
        URL.createObjectURL = vi.fn((blob: Blob) => {
            shown.push(blob);
            return `blob:${shown.length}`;
        }) as never;
        URL.revokeObjectURL = vi.fn();
    });

    afterEach(() => {
        clearMatrixMedia();
        vi.unstubAllGlobals();
    });

    it("locks files sent without words, each with its own key, and keeps them one send", async () => {
        await build().sendFiles(listOf(textFile("One.txt"), textFile("Two.txt")));
        const [one, two] = sent();
        await expectLocked([one, two], "text/plain");
        expect(one["universe.send_total"]).toBe(2);
        expect((one.file as { key?: { k: string } }).key?.k).not.toBe((two.file as { key?: { k: string } }).key?.k);
    });

    it("locks a file sent with words, and the words and the name are only in the message", async () => {
        await build().sendFilesWithWords(listOf(textFile()), "Read this");
        await expectLocked(sent(), "text/plain");
        expect(sent()[0]).toMatchObject({ body: "Read this", filename: "Notes.txt" });
    });

    it("locks a file sent with Send to", async () => {
        await build().sendFileOrThrow(textFile());
        await expectLocked(sent(), "text/plain");
    });

    it("locks a forwarded file", async () => {
        await build().sendForwardOrThrow(
            { kind: "file", words: "", files: [{ url: "blob:forwarded", name: "Notes.txt" }] } as never,
            ""
        );
        // A forward has no type that is safe to open in the page, so none is claimed
        await expectLocked(sent());
    });

    it("locks a voice note, and still finds one that arrived though its answer was lost", async () => {
        const note = new File([WORDS], "Voice message.m4a", { type: "audio/mp4" });
        const room = build();
        await room.sendVoiceNote(note, { duration: 1, waveform: [1] }).catch(() => undefined);
        await expectLocked(sent(), "audio/mp4");
        expect(room.voiceNoteArrived(note)).toBe(false);
        timeline = [{ status: null, getContent: () => sent()[0] }];
        expect(room.voiceNoteArrived(note)).toBe(true);
    });

    it("sends nothing at all when the file cannot be locked", async () => {
        const failed = vi.spyOn(crypto.subtle, "encrypt").mockRejectedValue(new Error("no lock"));
        await expect(build().sendFileOrThrow(textFile())).rejects.toThrow("no lock");
        failed.mockRestore();
        expect(uploadContent).not.toHaveBeenCalled();
        expect(sendMessage).not.toHaveBeenCalled();
    });

    it("sends a file as before in a chat without encryption", async () => {
        encrypted = false;
        const file = textFile();
        await build().sendFileOrThrow(file);
        expect(uploadContent).toHaveBeenCalledWith(file);
        expect(sent()[0]).toMatchObject({ url: "mxc://matrix.test/0", info: { size: file.size } });
        expect(sent()[0].file).toBeUndefined();
        expect(sent()[0].info.mimetype).toBeUndefined();
    });
});
