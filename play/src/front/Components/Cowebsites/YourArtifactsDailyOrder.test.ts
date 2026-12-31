import { afterEach, describe, expect, it, vi } from "vitest";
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
// Exercise the real window mount. The gallery can host publishing alone or the Discover tabs.
vi.mock("../../Artifacts/DailyPublishing/DailyPublishing.svelte", async () => ({
    default: (await import("./ArtifactTestStub.svelte")).default,
}));
vi.mock("../../Artifacts/Discover/GalleryWindow.svelte", async () => ({
    default: (await import("./ArtifactTestStub.svelte")).default,
}));

const read = vi.hoisted(() => ({ fetchPage: vi.fn() }));
vi.mock("../../Artifacts/chatArtifactsList", async () => {
    const real = await vi.importActual<typeof ChatArtifactsListModule>("../../Artifacts/chatArtifactsList");
    const list = new real.ArtifactsList((offset: number) => read.fetchPage(offset));
    return { ...real, yourArtifactsList: () => list };
});

import type { ChatArtifactPage } from "../../Artifacts/ArtifactApi";
import { mount } from "../../Artifacts/DailyPublishing/window";
import YourArtifactsCowebsiteComponent from "./YourArtifactsCowebsiteComponent.svelte";

describe("The publishing tabs in Your artifacts", () => {
    let target: HTMLElement | undefined;
    let component: YourArtifactsCowebsiteComponent | undefined;
    let stop: (() => void) | undefined;

    afterEach(() => {
        stop?.();
        component?.$destroy();
        target?.remove();
    });

    it("stay above the rows when the first page arrives after they are placed", async () => {
        let arrive: (page: ChatArtifactPage) => void = () => undefined;
        read.fetchPage.mockImplementation(
            () =>
                new Promise((resolve) => {
                    arrive = resolve;
                })
        );
        target = document.createElement("div");
        document.body.appendChild(target);
        component = new YourArtifactsCowebsiteComponent({ target, props: { visible: true } });
        await vi.waitFor(() => expect(read.fetchPage).toHaveBeenCalled());
        const panel = target.querySelector<HTMLElement>(".your-artifacts");
        if (!panel) throw new Error("Expected the window");
        stop = mount(panel);

        arrive({
            artifacts: [
                {
                    id: "a",
                    title: "Page a",
                    kind: "app",
                    makerName: "Scout",
                    owner: null,
                    version: 1,
                    yours: true,
                    updatedAt: "2026-12-09T10:00:00Z",
                },
            ],
            total: 1,
            next: null,
        });
        await vi.waitFor(() => expect(panel.querySelector(".list > section")).not.toBeNull());

        const tabs = panel.querySelector(".list > [data-stub]");
        const rows = panel.querySelector(".list > section");
        if (!tabs || !rows) throw new Error("Expected the tabs and the rows");
        expect(tabs.compareDocumentPosition(rows) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
});
