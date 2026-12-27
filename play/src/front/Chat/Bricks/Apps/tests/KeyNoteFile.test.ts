import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "https://play.test/" }));
vi.mock("../../../../Connection/LocalUserStore", () => ({ localUserStore: { getAuthToken: () => "play-token" } }));

import { removeSentFile } from "../KeyNoteFile";

describe("removeSentFile", () => {
    const fetched = vi.fn();
    const content = { url: "mxc://matrix.test/abc" };
    const token = () => "chat-token";

    beforeEach(() => {
        vi.useFakeTimers();
        fetched.mockReset().mockResolvedValue({ ok: true, status: 200 });
        vi.stubGlobal("fetch", fetched);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("asks once when that works", async () => {
        const after = vi.fn();
        await removeSentFile(content, token, after);
        expect(fetched).toHaveBeenCalledTimes(1);
        expect(JSON.parse(fetched.mock.calls[0][1].body as string)).toEqual({
            matrixAccessToken: "chat-token",
            file: "mxc://matrix.test/abc",
        });
        expect(after).toHaveBeenCalledTimes(1);
    });

    it("lets the message go after the first try, and tries the file again until it is gone", async () => {
        fetched.mockRejectedValueOnce(new Error("timed out")).mockResolvedValueOnce({ ok: false, status: 502 });
        const after = vi.fn();
        const emptied: Record<string, unknown> = { ...content };
        const done = removeSentFile(emptied, token, after);
        await vi.advanceTimersByTimeAsync(0);
        expect(after).toHaveBeenCalledTimes(1);
        // Deleting the message empties its content: the address was already read
        delete emptied.url;
        await vi.runAllTimersAsync();
        await done;
        expect(fetched).toHaveBeenCalledTimes(3);
        expect(after).toHaveBeenCalledTimes(1);
    });

    it("gives up after a few tries and says so", async () => {
        fetched.mockResolvedValue({ ok: false, status: 502 });
        const done = expect(removeSentFile(content, token, vi.fn())).rejects.toThrow("answered 502");
        await vi.runAllTimersAsync();
        await done;
        expect(fetched).toHaveBeenCalledTimes(5);
    });

    it("finds the address of a file in an encrypted chat", async () => {
        await removeSentFile({ file: { url: "mxc://matrix.test/enc" } }, token, vi.fn());
        expect(JSON.parse(fetched.mock.calls[0][1].body as string).file).toBe("mxc://matrix.test/enc");
    });
});
