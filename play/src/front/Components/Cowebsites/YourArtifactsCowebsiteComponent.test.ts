import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import { readable } from "svelte/store";
import type * as ChatArtifactsListModule from "../../Artifacts/chatArtifactsList";

vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount } = await import("svelte/internal");
    return { ...svelte, onMount };
});
vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

// Every text is the key it comes from
vi.mock("../../../i18n/i18n-svelte", () => {
    const deep = (): unknown => new Proxy(() => "", { get: () => deep() });
    return { default: readable(deep()), locale: readable("en") };
});
vi.mock("../EmbedScreens/OpenHereRow.svelte", async () => ({
    default: (await import("./ArtifactTestStub.svelte")).default,
}));
vi.mock("../EmbedScreens/OpenHereItemIcon.svelte", async () => ({
    default: (await import("./ArtifactTestStub.svelte")).default,
}));
vi.mock("../../Chat/Components/Room/Details/ArtifactRow.svelte", async () => ({
    default: (await import("./ArtifactTestStub.svelte")).default,
}));

const read = vi.hoisted(() => ({ fetchPage: vi.fn() }));
vi.mock("../../Artifacts/chatArtifactsList", async () => {
    const real = await vi.importActual<typeof ChatArtifactsListModule>("../../Artifacts/chatArtifactsList");
    const list = new real.ArtifactsList((offset: number) => read.fetchPage(offset));
    return { ...real, yourArtifactsList: () => list };
});

import { destination } from "../../Artifacts/Discover/open";
import { libraryDestination } from "../../Artifacts/Library/state";
import { yourArtifactsList } from "../../Artifacts/chatArtifactsList";
import type { ChatArtifact, ChatArtifactPage } from "../../Artifacts/ArtifactApi";
import YourArtifactsCowebsiteComponent from "./YourArtifactsCowebsiteComponent.svelte";

const row = (id: string): ChatArtifact => ({
    id,
    title: `Page ${id}`,
    kind: "app",
    makerName: "Scout",
    owner: null,
    version: 1,
    yours: true,
    updatedAt: "2026-12-09T10:00:00Z",
});
const page = (ids: string[], next: number | null, total = 3): ChatArtifactPage => ({
    artifacts: ids.map(row),
    total,
    next,
});

describe("Your artifacts in the window", () => {
    let target: HTMLElement;
    let component: YourArtifactsCowebsiteComponent | undefined;

    beforeEach(() => {
        read.fetchPage.mockReset();
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        component?.$destroy();
        component = undefined;
        target.remove();
    });

    it("reads the list again from the top when its tab is back, even while the next page is still on its way", async () => {
        // The first page, with a next one
        read.fetchPage.mockResolvedValueOnce(page(["a", "b"], 2));
        component = new YourArtifactsCowebsiteComponent({ target, props: { visible: true } });
        await vi.waitFor(() => expect(read.fetchPage).toHaveBeenCalledWith(0));
        const list = yourArtifactsList();
        await vi.waitFor(() => {
            let loaded = false;
            list.subscribe((state) => (loaded = state.loaded))();
            expect(loaded).toBe(true);
        });

        // The next page is asked for and is slow, and the person goes to another tab
        let finishNext: (answer: ChatArtifactPage) => void = () => undefined;
        read.fetchPage.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishNext = resolve;
                })
        );
        const loadingMore = list.loadMore();
        component.$set({ visible: false });
        await tick();
        // Meanwhile one of the first page's rows was unpublished (the list from the top no longer has it)
        read.fetchPage.mockResolvedValueOnce(page(["b"], null, 1));
        component.$set({ visible: true });
        await tick();
        // Back: the list is read from the top at once, not left to wait for the page that is still on its way
        await vi.waitFor(() => expect(read.fetchPage).toHaveBeenCalledTimes(3));
        expect(read.fetchPage).toHaveBeenLastCalledWith(0);

        // The slow page comes in after: it is not added to rows that are out of date
        finishNext(page(["c"], null));
        await loadingMore;
        let ids: string[] = [];
        list.subscribe((state) => (ids = state.artifacts.map((artifact) => artifact.id)))();
        expect(ids).toEqual(["b"]);
    });

    it("returns from the maker’s counts to the same row or a newly requested gallery tab", async () => {
        const shared = { ...row("shared"), openScope: "link", opens7d: { opened: 23, capped: false } };
        read.fetchPage.mockResolvedValueOnce({ artifacts: [shared, row("private")], total: 2, next: null });
        await yourArtifactsList().refresh();
        const request = vi.fn(() => new Promise<Response>(() => {}));
        vi.stubGlobal("fetch", request);
        try {
            component = new YourArtifactsCowebsiteComponent({ target, props: { visible: true } });
            const eyes = target.querySelectorAll<HTMLButtonElement>('[data-testid="artifactOpens"]');
            expect(eyes).toHaveLength(1);
            const eye = eyes[0];
            const list = target.querySelector('[data-testid="yourArtifacts"]');
            const inspect = async () => {
                eye.click();
                await tick();
                expect(list?.classList.contains("hidden")).toBe(true);
                expect(target.querySelector('[data-testid="opensDetail"]')).not.toBeNull();
            };
            await inspect();
            target.querySelector<HTMLButtonElement>('button[aria-label="Back to Your artifacts"]')?.click();
            await tick();
            expect(list?.classList.contains("hidden")).toBe(false);
            expect(document.activeElement).toBe(eye);

            await inspect();
            destination.set({ artifactId: "shared" });
            await tick();
            expect(list?.classList.contains("hidden")).toBe(false);
            expect(target.querySelector('[data-testid="opensDetail"]')).toBeNull();
            destination.set(undefined);
            await tick();

            await inspect();
            libraryDestination.set({ teamId: "falcon" });
            await tick();
            expect(list?.classList.contains("hidden")).toBe(false);
            expect(target.querySelector('[data-testid="opensDetail"]')).toBeNull();
            expect(request).toHaveBeenCalledTimes(3);
        } finally {
            vi.unstubAllGlobals();
            destination.set(undefined);
            libraryDestination.set(undefined);
        }
    });
});
