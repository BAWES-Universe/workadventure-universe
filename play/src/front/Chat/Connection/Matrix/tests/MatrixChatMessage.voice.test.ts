import { describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import type { ChatMessageContent } from "../../ChatConnection";

vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn(() => ({ url: Promise.resolve("blob:https://play.test/voice"), release: vi.fn() })),
}));
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: () => undefined,
}));

import { MatrixChatMessage } from "../MatrixChatMessage";
import { holdMatrixMedia } from "../MatrixMedia";
import { getMediaCaption } from "../../../Components/Room/MessageActions/messageActions";

function fakeEvent(content: Record<string, unknown>): MatrixEvent {
    return {
        getId: () => "$event",
        getDate: () => new Date(0),
        getSender: () => "@alice:matrix.test",
        getOriginalContent: () => content,
        getUnsigned: () => ({}),
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        replacingEventId: () => undefined,
        replyEventId: undefined,
        on: () => {},
        off: () => {},
    } as unknown as MatrixEvent;
}

const room = {
    client: {
        getUserId: () => "@me:matrix.test",
        getSafeUserId: () => "@me:matrix.test",
        getUser: () => null,
    },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
    findEventById: () => undefined,
} as unknown as Room;

function contentOf(content: Record<string, unknown>) {
    return get(new MatrixChatMessage(fakeEvent(content), room).content);
}

describe("a Matrix voice message", () => {
    // What Element X and Element Web send, and what our own voice notes send.
    const voice = {
        msgtype: "m.audio",
        body: "Voice message",
        url: "mxc://matrix.test/voice",
        info: { duration: 12000, mimetype: "audio/ogg", size: 4000 },
        "org.matrix.msc1767.audio": { duration: 12000, waveform: [0, 512, 1024, 256] },
        "org.matrix.msc3245.voice": {},
    };

    it("is flagged as a voice message with its length and shape, and has no caption", () => {
        const shown = contentOf(voice);

        expect(shown.isVoice).toBe(true);
        expect(shown.voiceDuration).toBe(12);
        expect(shown.voiceWaveform).toEqual([0.08, 0.5, 1, 0.25]);
        expect(getMediaCaption(shown)).toBeUndefined();
    });

    it("takes its length from the file info when the audio block has none", () => {
        const shown = contentOf({ ...voice, "org.matrix.msc1767.audio": { waveform: [100, 200] } });

        expect(shown.voiceDuration).toBe(12);
    });

    it("still plays when its sender wrote no length or shape", () => {
        const shown = contentOf({ msgtype: "m.audio", body: "Voice message", url: "mxc://x/y", "m.voice": {} });

        expect(shown.isVoice).toBe(true);
        expect(shown.voiceDuration).toBeUndefined();
        expect(shown.voiceWaveform).toBeUndefined();
    });

    it("is not one for an audio file", () => {
        const shown = contentOf({
            msgtype: "m.audio",
            body: "Interview.mp3",
            url: "mxc://x/y",
            info: { duration: 5000 },
        });

        expect(shown.isVoice).toBe(false);
        expect(shown.voiceDuration).toBeUndefined();
        expect(shown.filename).toBe("Interview.mp3");
    });
});

describe("a Matrix audio file that could not be fetched", () => {
    it("says so instead of loading for ever, and tries again when shown again", async () => {
        const message = new MatrixChatMessage(
            fakeEvent({ msgtype: "m.audio", body: "Interview.mp3", url: "mxc://matrix.test/gone" }),
            room
        );
        vi.mocked(holdMatrixMedia).mockReturnValueOnce({ url: Promise.resolve(undefined), release: vi.fn() });

        let shown: ChatMessageContent | undefined;
        const unsubscribe = message.content.subscribe((content) => (shown = content));
        await vi.waitFor(() => expect(shown?.mediaFailed).toBe(true));
        expect(shown?.url).toBeUndefined();
        unsubscribe();

        const again = message.content.subscribe((content) => (shown = content));
        expect(shown?.mediaFailed).toBeUndefined();
        await vi.waitFor(() => expect(shown?.url).toBe("blob:https://play.test/voice"));
        expect(shown?.mediaFailed).toBeUndefined();
        again();
    });
});

describe("an oversized attachment", () => {
    it.each(["m.file", "m.image", "m.audio", "m.video"])(
        "holds %s until the person asks to load it",
        async (msgtype) => {
            const message = new MatrixChatMessage(
                fakeEvent({
                    msgtype,
                    body: "Sample",
                    url: "mxc://matrix.test/large",
                    info: { size: 21 * 1024 * 1024 },
                }),
                room
            );
            vi.mocked(holdMatrixMedia).mockClear();
            const unsubscribe = message.content.subscribe(() => undefined);
            expect(holdMatrixMedia).not.toHaveBeenCalled();
            get(message.content).loadFile?.();
            expect(holdMatrixMedia).toHaveBeenCalledOnce();
            await vi.waitFor(() => expect(get(message.content).url).toBeDefined());
            expect(get(message.content).loadFile).toBeUndefined();
            unsubscribe();
        }
    );
});

describe("a send with a lost file and one that waits for a tap", () => {
    it("shows both at once", async () => {
        const file = (body: string, size: number) =>
            new MatrixChatMessage(
                fakeEvent({ msgtype: "m.file", body, url: "mxc://matrix.test/" + body, info: { size } }),
                room
            );
        const lost = file("lost.pdf", 10);
        vi.mocked(holdMatrixMedia).mockReturnValue({ url: Promise.resolve(undefined), release: vi.fn() });
        lost.joinGroup([lost, file("large.pdf", 21 * 1024 * 1024)]);
        let shown: ChatMessageContent | undefined;
        const unsubscribe = lost.content.subscribe((content) => (shown = content));
        await vi.waitFor(() => expect(shown?.unavailable).toEqual([{ name: "lost.pdf", gone: false }]));
        expect(shown?.deferredFiles).toHaveLength(1);
        expect(shown?.mediaFailed).toBeUndefined();
        unsubscribe();
    });
});
