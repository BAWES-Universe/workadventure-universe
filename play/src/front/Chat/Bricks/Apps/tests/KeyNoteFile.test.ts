import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "https://play.test/" }));
vi.mock("../../../../Connection/LocalUserStore", () => ({ localUserStore: { getAuthToken: () => "play-token" } }));

import { removeSentFile } from "../KeyNoteFile";

describe("removeSentFile", () => {
    const fetched = vi.fn();
    const file = "mxc://matrix.test/abc";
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
        await removeSentFile(file, token, after);
        expect(fetched).toHaveBeenCalledTimes(1);
        expect(JSON.parse(fetched.mock.calls[0][1].body as string)).toEqual({ matrixAccessToken: "chat-token", file });
        expect(after).toHaveBeenCalledTimes(1);
    });

    it("says after the first try, and tries the file again until it is gone", async () => {
        fetched.mockRejectedValueOnce(new Error("timed out")).mockResolvedValueOnce({ ok: false, status: 502 });
        const after = vi.fn();
        const done = removeSentFile(file, token, after);
        await vi.advanceTimersByTimeAsync(0);
        expect(after).toHaveBeenCalledTimes(1);
        await vi.runAllTimersAsync();
        await done;
        expect(fetched).toHaveBeenCalledTimes(3);
        expect(after).toHaveBeenCalledTimes(1);
    });

    it("gives up after a few tries and says so", async () => {
        fetched.mockResolvedValue({ ok: false, status: 502 });
        const done = expect(removeSentFile(file, token, vi.fn())).rejects.toThrow("answered 502");
        await vi.runAllTimersAsync();
        await done;
        expect(fetched).toHaveBeenCalledTimes(5);
    });
});
