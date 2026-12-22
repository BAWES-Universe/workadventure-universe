import { afterEach, describe, expect, it, vi } from "vitest";

type Handler = ((event: unknown) => void) | null;

/** An IndexedDB that opens when the test says so, with one store that records what was put in it. */
function fakeIndexedDb() {
    const written: unknown[] = [];
    const request: { onsuccess: Handler; onerror: Handler; onupgradeneeded: Handler } = {
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
    };
    const db = {
        transaction: () => {
            const transaction: { oncomplete: Handler; objectStore: () => unknown } = {
                oncomplete: null,
                objectStore: () => ({
                    put: (value: unknown) => {
                        queueMicrotask(() => {
                            written.push(value);
                            transaction.oncomplete?.({});
                        });
                    },
                }),
            };
            return transaction;
        },
    };
    vi.stubGlobal("indexedDB", { open: () => request });
    return {
        written,
        succeed: () => request.onsuccess?.({ target: { result: db } }),
        fail: () => request.onerror?.(new Event("error")),
    };
}

const draft = { id: "!a-@me", roomId: "!a", userId: "@me", message: "see you" };

describe("saving a draft", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        vi.resetModules();
    });

    it("waits for the database to open, and resolves once the words are written", async () => {
        const database = fakeIndexedDb();
        const { draftMessageService } = await import("../DraftMessageService");
        const saved = draftMessageService.saveDraft(draft);
        expect(database.written).toEqual([]);
        database.succeed();
        await saved;
        expect(database.written).toEqual([draft]);
    });

    it("rejects when the database cannot be opened", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const database = fakeIndexedDb();
        const { draftMessageService } = await import("../DraftMessageService");
        database.fail();
        await expect(draftMessageService.saveDraft(draft)).rejects.toThrow();
    });
});
