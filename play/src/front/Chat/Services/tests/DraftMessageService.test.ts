import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DraftMessage, draftMessageService } from "../DraftMessageService";

// Just enough of IndexedDB for one store: the tests run without a browser's
const stored = new Map<string, DraftMessage>();
function fakeIndexedDB() {
    const store = {
        get: (id: string) => {
            const request: { onsuccess?: (event: unknown) => void } = {};
            queueMicrotask(() => request.onsuccess?.({ target: { result: stored.get(id) } }));
            return request;
        },
        put: (draft: DraftMessage) => void stored.set(draft.id, draft),
    };
    const db = {
        transaction: () => {
            const transaction: { oncomplete?: () => void; objectStore: () => typeof store } = {
                objectStore: () => store,
            };
            setTimeout(() => transaction.oncomplete?.(), 0);
            return transaction;
        },
    };
    return {
        open: () => {
            const request: { onsuccess?: (event: unknown) => void } = {};
            queueMicrotask(() => request.onsuccess?.({ target: { result: db } }));
            return request;
        },
    };
}

describe("adding a late reply to a saved draft", () => {
    let service: typeof draftMessageService;
    beforeAll(async () => {
        vi.stubGlobal("indexedDB", fakeIndexedDB());
        service = (await import("../DraftMessageService")).draftMessageService;
        await Promise.resolve();
    });
    const draft = (savedBy: string, replyingToMessageId: string | null = null): DraftMessage => ({
        id: "!a-0",
        roomId: "!a",
        userId: "0",
        message: "hello",
        replyingToMessageId,
        savedBy,
    });

    it("adds it to the draft the asking box saved", async () => {
        stored.set("!a-0", draft("old"));
        await service.addReplyIfSavedBy("!a-0", "old", "$one");
        expect(stored.get("!a-0")).toEqual(draft("old", "$one"));
    });

    it("leaves a draft saved since, one with a reply, and a deleted one", async () => {
        stored.set("!a-0", draft("new"));
        await service.addReplyIfSavedBy("!a-0", "old", "$one");
        expect(stored.get("!a-0")).toEqual(draft("new"));

        stored.set("!a-0", draft("old", "$other"));
        await service.addReplyIfSavedBy("!a-0", "old", "$one");
        expect(stored.get("!a-0")).toEqual(draft("old", "$other"));

        stored.clear();
        await service.addReplyIfSavedBy("!a-0", "old", "$one");
        expect(stored.size).toBe(0);
    });

    it("writes a draft worked out from the saved one", async () => {
        stored.set("!a-0", draft("old", "$one"));
        await service.updateDraft("!a-0", (saved) => ({ ...draft("new"), message: saved?.message ?? "" }));
        expect(stored.get("!a-0")).toEqual(draft("new"));
    });
});
