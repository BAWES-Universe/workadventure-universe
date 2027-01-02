import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { MatrixEvent, Room } from "matrix-js-sdk";

const media = vi.hoisted(() => ({
    holdMatrixMedia: vi.fn(() => ({ url: Promise.resolve("blob:https://play.test/file"), release: vi.fn() })),
    resolveMatrixMediaUrl: vi.fn(() => Promise.resolve("blob:https://play.test/later")),
}));
vi.mock("../MatrixMedia", () => media);
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: () => undefined,
}));

import { MatrixChatMessage } from "../MatrixChatMessage";
import { PAGE_AUTO_BYTES } from "../../../../FileViewer/htmlPage";
import { resolveFileAddress } from "../../../../FileViewer/laterFiles";
import { getSaveableFiles } from "../../../Components/Room/MessageActions/messageActions";

function fakeEvent(content: Record<string, unknown>): MatrixEvent {
    return {
        getId: () => "$page",
        getDate: () => new Date(0),
        getSender: () => "@alice:matrix.test",
        getOriginalContent: () => content,
        getUnsigned: () => ({}),
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        replacingEventId: () => undefined,
        on: () => {},
        off: () => {},
    } as unknown as MatrixEvent;
}

const room = {
    client: { getUserId: () => "@me:matrix.test", getSafeUserId: () => "@me:matrix.test", getUser: () => null },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
    findEventById: () => undefined,
} as unknown as Room;

function file(name: string, size: number | undefined, more: Record<string, unknown> = {}): MatrixChatMessage {
    return new MatrixChatMessage(
        fakeEvent({ msgtype: "m.file", body: name, url: "mxc://matrix.test/a", info: { size }, ...more }),
        room
    );
}

describe("a big web page file in chat", () => {
    beforeEach(() => vi.clearAllMocks());

    it.each([PAGE_AUTO_BYTES + 1, 21 * 1024 * 1024])("waits for one tap at %i bytes", async (size) => {
        const message = file("tour.html", size);
        const seen = vi.fn();
        const stop = message.content.subscribe(seen);

        expect(media.holdMatrixMedia).not.toHaveBeenCalled();
        expect(get(message.content).url).toBeUndefined();
        expect(get(message.content).deferred?.size).toBe(size);
        expect(get(message.content).loadFile).toBeUndefined();

        get(message.content).deferred?.load();
        await vi.waitFor(() => expect(get(message.content).url).toBe("blob:https://play.test/file"));

        expect(media.holdMatrixMedia).toHaveBeenCalledTimes(1);
        expect(get(message.content).asked).toBe(true);
        stop();
    });

    it("goes back to asking when the download fails, and can still be saved", async () => {
        media.holdMatrixMedia.mockReturnValueOnce({ url: Promise.reject(new Error("offline")), release: vi.fn() });
        vi.spyOn(console, "error").mockImplementationOnce(() => {});
        const message = file("tour.html", PAGE_AUTO_BYTES + 1);
        const stop = message.content.subscribe(() => {});

        get(message.content).deferred?.load();
        expect(getSaveableFiles(message.type, get(message.content))).toHaveLength(1);
        await vi.waitFor(() => expect(get(message.content).asked).toBeUndefined());

        expect(get(message.content).mediaFailed).toBeUndefined();
        get(message.content).deferred?.load();
        await vi.waitFor(() => expect(get(message.content).url).toBe("blob:https://play.test/file"));
        stop();
    });

    it("can still be saved or sent on before it is loaded: it is fetched then", async () => {
        const message = file("tour.html", PAGE_AUTO_BYTES + 1);
        const stop = message.content.subscribe(() => {});

        const files = getSaveableFiles(message.type, get(message.content));
        expect(files.map((saved) => saved.name)).toEqual(["tour.html"]);
        await expect(resolveFileAddress(files[0].url)).resolves.toBe("blob:https://play.test/later");
        stop();
    });

    it.each([
        ["a small web page file", "week.html", PAGE_AUTO_BYTES, {}],
        ["a big file of another kind", "plan.pdf", PAGE_AUTO_BYTES * 2, {}],
        ["a web page file whose size nobody wrote", "old.html", undefined, {}],
        [
            "a big web page file sent with others",
            "tour.html",
            PAGE_AUTO_BYTES * 2,
            { "universe.send_group": "g1", "universe.send_total": 2 },
        ],
    ])("leaves %s to load as before", async (_what, name, size, more) => {
        const message = file(name, size, more);
        const stop = message.content.subscribe(() => {});

        expect(get(message.content).deferred).toBeUndefined();
        await vi.waitFor(() => expect(media.holdMatrixMedia).toHaveBeenCalled());
        stop();
    });
});
