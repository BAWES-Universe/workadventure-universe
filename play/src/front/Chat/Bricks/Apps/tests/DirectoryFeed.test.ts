import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { createDirectoryFeed, mergePage, DEBOUNCE_MS, type FeedQuery } from "../DirectoryFeed";
import type { DirectoryApp } from "../Directory";

const app = (key: string, over: Partial<DirectoryApp> = {}): DirectoryApp => ({
    key,
    name: key.toUpperCase(),
    blurb: "",
    groups: [],
    connect: "signIn",
    logo: null,
    actions: 1,
    connectionId: null,
    asked: false,
    ...over,
});
const page = (keys: string[], total: number, nextCursor: string | null = null) => ({
    total,
    apps: keys.map((key) => app(key)),
    nextCursor,
});
const flush = async () => {
    await vi.advanceTimersByTimeAsync(0);
};

/** A fetcher whose answers are given by the test, one question at a time */
function controlled() {
    const asked: { query: FeedQuery; answer: (value: unknown) => void; fail: (error: Error) => void }[] = [];
    const fetchPage = vi.fn(
        (query: FeedQuery) =>
            new Promise<unknown>((resolve, reject) => {
                asked.push({ query, answer: resolve, fail: reject });
            })
    );
    return { asked, fetchPage };
}

describe("the Apps list feed", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("joins pages without listing an App twice", () => {
        expect(mergePage([app("a"), app("b")], [app("b"), app("c")]).map((one) => one.key)).toEqual(["a", "b", "c"]);
    });

    it("reads the first page when the group is set, and the next page with its cursor", async () => {
        const { asked, fetchPage } = controlled();
        const feed = createDirectoryFeed(fetchPage);
        feed.setGroup(undefined);
        expect(asked).toHaveLength(1);
        expect(asked[0].query).toEqual({ q: "", group: undefined, cursor: null, limit: 50 });
        expect(get(feed).loading).toBe(true);
        asked[0].answer(page(["a", "b"], 5, "2"));
        await flush();
        expect(get(feed)).toMatchObject({ total: 5, nextCursor: "2", loading: false, settled: true });
        feed.more();
        expect(asked[1].query.cursor).toBe("2");
        // A second ask while one is on its way does nothing
        feed.more();
        expect(asked).toHaveLength(2);
        asked[1].answer(page(["b", "c"], 5, null));
        await flush();
        expect(get(feed).apps.map((one) => one.key)).toEqual(["a", "b", "c"]);
        expect(get(feed).nextCursor).toBeNull();
        feed.more();
        expect(asked).toHaveLength(2);
    });

    it("waits for the person to stop typing, and asks only for the last word", async () => {
        const { asked, fetchPage } = controlled();
        const feed = createDirectoryFeed(fetchPage);
        feed.setGroup(undefined);
        asked[0].answer(page(["a"], 1));
        await flush();
        feed.setQuery("b");
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 50);
        feed.setQuery("bu");
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 50);
        feed.setQuery("buff");
        expect(asked).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
        expect(asked).toHaveLength(2);
        expect(asked[1].query.q).toBe("buff");
    });

    it("never shows an older answer that arrives after a newer question", async () => {
        const { asked, fetchPage } = controlled();
        const feed = createDirectoryFeed(fetchPage, { debounceMs: 10 });
        feed.setQuery("a");
        await vi.advanceTimersByTimeAsync(10);
        feed.setQuery("ab");
        await vi.advanceTimersByTimeAsync(10);
        expect(asked.map((one) => one.query.q)).toEqual(["a", "ab"]);
        asked[1].answer(page(["new"], 1));
        await flush();
        asked[0].answer(page(["old"], 1));
        await flush();
        expect(get(feed).apps.map((one) => one.key)).toEqual(["new"]);
    });

    it("drops a further page that was on its way when the question changed", async () => {
        const { asked, fetchPage } = controlled();
        const feed = createDirectoryFeed(fetchPage, { debounceMs: 10 });
        feed.setGroup(undefined);
        asked[0].answer(page(["a"], 9, "1"));
        await flush();
        feed.more();
        feed.setGroup("social");
        asked[1].answer(page(["late"], 9, "2"));
        await flush();
        asked[2].answer(page(["social-1"], 1));
        await flush();
        expect(get(feed).apps.map((one) => one.key)).toEqual(["social-1"]);
        expect(get(feed).group).toBe("social");
        expect(asked[2].query.group).toBe("social");
        expect(asked[2].query.cursor).toBeNull();
    });

    it("says the first page failed, keeps nothing wrong, and reads again on retry", async () => {
        const { asked, fetchPage } = controlled();
        const feed = createDirectoryFeed(fetchPage);
        feed.setGroup(undefined);
        asked[0].fail(new Error("down"));
        await flush();
        expect(get(feed)).toMatchObject({ failed: true, loading: false, apps: [] });
        feed.retry();
        expect(get(feed).failed).toBe(false);
        asked[1].answer(page(["a"], 1));
        await flush();
        expect(get(feed)).toMatchObject({ failed: false, apps: [expect.objectContaining({ key: "a" })] });
    });

    it("keeps the Apps read so far when a further page fails, and lets it be asked again", async () => {
        const { asked, fetchPage } = controlled();
        const feed = createDirectoryFeed(fetchPage);
        feed.setGroup(undefined);
        asked[0].answer(page(["a"], 3, "1"));
        await flush();
        feed.more();
        asked[1].fail(new Error("down"));
        await flush();
        expect(get(feed)).toMatchObject({ failed: false, failedMore: true, loadingMore: false, nextCursor: "1" });
        expect(get(feed).apps).toHaveLength(1);
        feed.more();
        expect(asked).toHaveLength(3);
        expect(get(feed).failedMore).toBe(false);
    });

    it("counts an answer it cannot read as a failed read", async () => {
        const { asked, fetchPage } = controlled();
        const feed = createDirectoryFeed(fetchPage);
        feed.setGroup(undefined);
        asked[0].answer({ apps: "nope" });
        await flush();
        expect(get(feed).failed).toBe(true);
    });

    it("does nothing after it was destroyed", async () => {
        const { asked, fetchPage } = controlled();
        const feed = createDirectoryFeed(fetchPage);
        feed.setGroup(undefined);
        feed.destroy();
        asked[0].answer(page(["a"], 1));
        await flush();
        expect(get(feed).apps).toEqual([]);
    });
});
