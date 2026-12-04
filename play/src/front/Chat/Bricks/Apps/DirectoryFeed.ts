import { writable } from "svelte/store";
import type { Readable } from "svelte/store";
import { parseDirectoryPage, searchWord, type DirectoryApp, type DirectoryPage } from "./Directory";

/**
 * The list under the Apps page: the directory read a page at a time, narrowed on Orbit by what the person typed and the group they
 * picked. Only the newest question is ever shown (an older answer arriving late is dropped), a typed word waits a moment before it
 * is asked, and a page that was on its way when the question changed never lands on the new list. Nothing in here reads a page or
 * a global, so every rule can be tested with a fetcher of its own.
 */

export const DEBOUNCE_MS = 250;
export const PAGE_SIZE = 50;

export interface FeedQuery {
    q: string;
    group: string | undefined;
    cursor: string | null;
    limit: number;
}

export interface FeedState {
    /** What was typed (trimmed), and the group: what the list below is for */
    q: string;
    group: string | undefined;
    apps: DirectoryApp[];
    /** How many Apps match, as Orbit counts them: not only the ones read so far */
    total: number;
    nextCursor: string | null;
    /** The first page of this question is out (the list is empty or the one before) */
    loading: boolean;
    /** A further page is out */
    loadingMore: boolean;
    /** The first page could not be read */
    failed: boolean;
    /** A further page could not be read: "Show more" is still there to try again */
    failedMore: boolean;
    /** At least one answer for the current question has arrived */
    settled: boolean;
}

const initial: FeedState = {
    q: "",
    group: undefined,
    apps: [],
    total: 0,
    nextCursor: null,
    loading: false,
    loadingMore: false,
    failed: false,
    failedMore: false,
    settled: false,
};

/** Pages joined: an App already there (a page moved under it while the person read) is not listed twice */
export function mergePage(have: readonly DirectoryApp[], page: readonly DirectoryApp[]): DirectoryApp[] {
    const seen = new Set(have.map((app) => app.key));
    return [...have, ...page.filter((app) => !seen.has(app.key))];
}

export interface DirectoryFeed extends Readable<FeedState> {
    /** What the person typed: the list is asked for after a short wait, and only the last word typed is asked */
    setQuery(typed: string): void;
    /** A group chip (or none): asked at once */
    setGroup(group: string | undefined): void;
    /** The next page, when there is one and none is on its way */
    more(): void;
    /** Asks again for the first page of the same question */
    retry(): void;
    destroy(): void;
}

export function createDirectoryFeed(
    fetchPage: (query: FeedQuery) => Promise<unknown>,
    options: { debounceMs?: number; limit?: number } = {}
): DirectoryFeed {
    const wait = options.debounceMs ?? DEBOUNCE_MS;
    const limit = options.limit ?? PAGE_SIZE;
    const store = writable<FeedState>({ ...initial });
    let state: FeedState = { ...initial };
    const set = (next: FeedState) => {
        state = next;
        store.set(next);
    };
    // Counts the questions: an answer belongs to the question it was asked for, and to no other
    let question = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let destroyed = false;

    async function ask(cursor: string | null) {
        const mine = question;
        const first = cursor === null;
        set({
            ...state,
            loading: first,
            loadingMore: !first,
            failed: first ? false : state.failed,
            failedMore: false,
        });
        let page: DirectoryPage | undefined;
        try {
            page = parseDirectoryPage(await fetchPage({ q: state.q, group: state.group, cursor, limit }));
            if (!page) throw new Error("The Apps answer could not be read");
        } catch (error) {
            if (mine !== question || destroyed) return;
            console.warn("Could not read the Apps", error);
            set(
                first
                    ? { ...state, loading: false, failed: true, settled: true }
                    : { ...state, loadingMore: false, failedMore: true }
            );
            return;
        }
        if (mine !== question || destroyed) return;
        set({
            ...state,
            apps: first ? page.apps : mergePage(state.apps, page.apps),
            total: page.total,
            nextCursor: page.nextCursor,
            loading: false,
            loadingMore: false,
            failed: false,
            failedMore: false,
            settled: true,
        });
    }

    /** A new question: whatever is on its way is forgotten, and the list starts again (the old rows stay until the new ones come) */
    function begin() {
        question++;
        if (timer) clearTimeout(timer);
        timer = undefined;
        void ask(null);
    }

    return {
        subscribe: store.subscribe,
        setQuery(typed) {
            const q = searchWord(typed);
            if (q === state.q && !timer) return;
            question++;
            if (timer) clearTimeout(timer);
            // The list is for the new word from this moment on: an older page that was on its way no longer counts
            set({ ...state, q, loading: true, loadingMore: false, failed: false, failedMore: false });
            timer = setTimeout(() => {
                timer = undefined;
                begin();
            }, wait);
        },
        setGroup(group) {
            if (group === state.group && state.settled) return;
            set({ ...state, group });
            begin();
        },
        more() {
            if (state.loading || state.loadingMore || timer || !state.nextCursor) return;
            void ask(state.nextCursor);
        },
        retry() {
            begin();
        },
        destroy() {
            destroyed = true;
            question++;
            if (timer) clearTimeout(timer);
            timer = undefined;
        },
    };
}
