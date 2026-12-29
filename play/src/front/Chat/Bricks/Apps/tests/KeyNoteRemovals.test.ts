import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Removals from "../KeyNoteRemovals";

vi.mock("../../../../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "https://play.test/" }));
vi.mock("../../../../Connection/LocalUserStore", () => ({ localUserStore: { getAuthToken: () => "play-token" } }));
vi.mock("@sentry/svelte", () => ({ captureException: vi.fn() }));

/** A page: what it keeps in memory is gone with it, what the device keeps is not. */
async function openPage(): Promise<typeof Removals> {
    vi.resetModules();
    return import("../KeyNoteRemovals");
}

/** The first request has gone out: the module that asks is loaded on its way there. */
async function firstTry(): Promise<void> {
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
}

/** Every try there will be. */
async function everyTry(): Promise<void> {
    await firstTry();
    await vi.runAllTimersAsync();
}

describe('"Delete for everyone" on a voice message', () => {
    const fetched = vi.fn();
    const deleteMessage = vi.fn();
    const message = {
        userId: "@alice:matrix.test",
        roomId: "!dm:matrix.test",
        eventId: "$voice",
        content: { url: "mxc://matrix.test/abc" } as Record<string, unknown>,
        accessToken: () => "chat-token",
        deleteMessage,
    };
    const client = {
        getUserId: () => message.userId,
        getAccessToken: () => "chat-token",
        fetchRoomEvent: vi.fn(),
        redactEvent: vi.fn(),
    };
    const kept = () => Object.keys(localStorage).filter((key) => key.startsWith("universe-chat-file-removal:"));
    const sent = () => fetched.mock.calls.map((call) => JSON.parse(call[1].body as string).file as string);
    const down = { ok: false, status: 502 };
    const gone = { ok: true, status: 200 };

    beforeEach(() => {
        vi.useFakeTimers();
        localStorage.clear();
        fetched.mockReset().mockResolvedValue(gone);
        vi.stubGlobal("fetch", fetched);
        deleteMessage.mockReset();
        client.fetchRoomEvent.mockReset().mockResolvedValue({ unsigned: { redacted_because: {} } });
        client.redactEvent.mockReset().mockResolvedValue({});
        vi.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("deletes the message at once, and is done when the file is confirmed gone", async () => {
        const page = await openPage();
        page.removeVoiceMessage(message);
        expect(deleteMessage).toHaveBeenCalledTimes(1);
        expect(get(page.removalStateOf("$voice"))).toBe("removing");
        expect(kept()).toHaveLength(1);
        await everyTry();
        expect(get(page.removalStateOf("$voice"))).toBeUndefined();
        expect(kept()).toHaveLength(0);
    });

    it("is still removing while a try that failed is waiting for the next one", async () => {
        fetched.mockResolvedValueOnce(down);
        const page = await openPage();
        page.removeVoiceMessage(message);
        await firstTry();
        expect(get(page.removalStateOf("$voice"))).toBe("removing");
        expect(kept()).toHaveLength(1);
        await everyTry();
        expect(fetched).toHaveBeenCalledTimes(2);
        expect(get(page.removalStateOf("$voice"))).toBeUndefined();
        expect(kept()).toHaveLength(0);
    });

    it("says it failed, keeps it, and tries the same file again when asked though the message is empty by then", async () => {
        fetched.mockResolvedValue(down);
        const page = await openPage();
        page.removeVoiceMessage(message);
        await everyTry();
        expect(get(page.removalStateOf("$voice"))).toBe("failed");
        expect(kept()).toHaveLength(1);

        fetched.mockReset().mockResolvedValue(gone);
        page.removeVoiceMessage({ ...message, content: {} });
        await everyTry();
        expect(sent()).toEqual(["mxc://matrix.test/abc"]);
        expect(get(page.removalStateOf("$voice"))).toBeUndefined();
        expect(kept()).toHaveLength(0);
    });

    it("takes it up after the page was closed, and finishes a message that was not deleted", async () => {
        fetched.mockResolvedValue(down);
        (await openPage()).removeVoiceMessage(message);
        await firstTry();
        vi.clearAllTimers();

        fetched.mockReset().mockResolvedValue(gone);
        client.fetchRoomEvent.mockResolvedValue({});
        const next = await openPage();
        next.resumeFileRemovals(client);
        expect(get(next.removalStateOf("$voice"))).toBe("removing");
        await everyTry();
        expect(client.redactEvent).toHaveBeenCalledWith("!dm:matrix.test", "$voice");
        expect(sent()).toEqual(["mxc://matrix.test/abc"]);
        expect(kept()).toHaveLength(0);
    });

    it("removes the file but is not done while the message will not delete", async () => {
        fetched.mockResolvedValue(down);
        (await openPage()).removeVoiceMessage(message);
        await firstTry();
        vi.clearAllTimers();

        fetched.mockReset().mockResolvedValue(gone);
        client.fetchRoomEvent.mockRejectedValue(new Error("offline"));
        const next = await openPage();
        next.resumeFileRemovals(client);
        await everyTry();
        expect(fetched).toHaveBeenCalledTimes(1);
        // The recording is gone by then: what is said is that the message is still there
        expect(get(next.removalStateOf("$voice"))).toBe("left");
        expect(kept()).toHaveLength(1);
    });

    it("does not run the same removal twice at once", async () => {
        const page = await openPage();
        page.removeVoiceMessage(message);
        page.removeVoiceMessage(message);
        page.resumeFileRemovals(client);
        await everyTry();
        expect(fetched).toHaveBeenCalledTimes(1);
    });

    it("waits for the first try before deleting the message where the device keeps nothing", async () => {
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new Error("full");
        });
        fetched.mockResolvedValue(down);
        const page = await openPage();
        page.removeVoiceMessage(message);
        expect(deleteMessage).not.toHaveBeenCalled();
        await everyTry();
        expect(deleteMessage).toHaveBeenCalledTimes(1);
        expect(get(page.removalStateOf("$voice"))).toBe("failed");
    });

    it("is another person's business to nobody else on the device, and is gone at sign-out", async () => {
        fetched.mockResolvedValue(down);
        const page = await openPage();
        page.removeVoiceMessage(message);
        await firstTry();
        vi.clearAllTimers();
        fetched.mockReset();

        (await openPage()).resumeFileRemovals({ ...client, getUserId: () => "@bob:matrix.test" });
        await firstTry();
        expect(fetched).not.toHaveBeenCalled();

        (await openPage()).forgetFileRemovals();
        expect(kept()).toHaveLength(0);
    });
});
