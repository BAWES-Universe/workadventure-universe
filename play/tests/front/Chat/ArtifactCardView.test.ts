import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import { get, readable } from "svelte/store";

vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount } = await import("svelte/internal");
    return { ...svelte, onMount };
});

const sheet = vi.hoisted(() => ({ lowerChatSheet: vi.fn(), bringOpenHereInFront: vi.fn() }));
vi.mock("../../../src/front/Chat/ChatSheetStore", () => ({ lowerChatSheet: sheet.lowerChatSheet }));
vi.mock("../../../src/front/Stores/SideWindowInFrontStore", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    bringOpenHereInFront: sheet.bringOpenHereInFront,
}));
// A pasted link's card asks Orbit again on the tap; these cards are a bot's, which never do.
vi.mock("../../../src/front/Artifacts/artifactLinkCard", () => ({ refreshLinkedArtifactCard: vi.fn() }));
// Every text is its own key, with what was put in it: "chat.artifacts.cardBy(Page,Scout)".
vi.mock("../../../src/i18n/i18n-svelte", () => {
    const deep = (path: string): unknown =>
        new Proxy((values?: Record<string, unknown>) => `${path}(${Object.values(values ?? {}).join(",")})`, {
            get: (_, key) => deep(path ? `${path}.${String(key)}` : String(key)),
        });
    return { default: readable(deep("")) };
});
const api = vi.hoisted(() => ({
    fetchArtifact: vi.fn(),
    fetchArtifactCode: vi.fn(),
    fetchArtifactVersions: vi.fn(),
    ArtifactRequestError: class extends Error {
        constructor(public readonly status: number, public readonly code: string) {
            super(code);
        }
        get notAvailable(): boolean {
            return this.status === 404;
        }
    },
}));
vi.mock("../../../src/front/Artifacts/ArtifactApi", () => api);

import ArtifactCardView from "../../../src/front/Artifacts/ArtifactCardView.svelte";
import { forgetVersionDates } from "../../../src/front/Artifacts/versionMadeAt";
import { ARTIFACT_CHAT_CONTEXT } from "../../../src/front/Artifacts/artifactChatContext";
import { openArtifactWindow } from "../../../src/front/Artifacts/openArtifact";
import { coWebsites } from "../../../src/front/Stores/CoWebsiteStore";
import type { ArtifactCard } from "../../../src/front/Artifacts/artifactCard";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const card = (version: number): ArtifactCard => ({
    id: ID,
    version,
    title: "Quests board",
    kind: "app",
    maker: undefined,
});

describe("an artifact card in the chat", () => {
    let target: HTMLElement;
    let component: { $destroy(): void } | undefined;

    beforeEach(() => {
        vi.clearAllMocks();
        coWebsites.empty();
        target = document.createElement("div");
        document.body.appendChild(target);
    });

    afterEach(() => {
        component?.$destroy();
        component = undefined;
        target.remove();
        coWebsites.empty();
    });

    function mountCard(version: number, props: Record<string, unknown> = {}): HTMLButtonElement {
        component = new ArtifactCardView({
            target,
            props: { card: card(version), makerName: "Scout", ...props },
            context: new Map([[ARTIFACT_CHAT_CONTEXT, () => ({ kind: "nearby", ref: "bubble" })]]),
        });
        return [
            ...target.querySelectorAll<HTMLButtonElement>('[data-testid="artifactCard"]'),
        ].pop() as HTMLButtonElement;
    }

    it("shows its title and opens the window at its version, naming the chat and the maker", async () => {
        const button = mountCard(2);
        expect(button.textContent).toContain("Quests board");
        expect(button.classList.contains("open")).toBe(false);

        button.click();
        await tick();

        const opened = openArtifactWindow(ID);
        expect(opened?.chat).toEqual({ kind: "nearby", ref: "bubble" });
        expect(get(opened!.version)).toBe(2);
        expect(get(opened!.summary).makerName).toBe("Scout");
        expect(sheet.lowerChatSheet).toHaveBeenCalledTimes(1);
        expect(button.classList.contains("open")).toBe(true);
    });

    it("reuses the open window for another card of the same artifact and moves it to that version", async () => {
        const first = mountCard(1);
        first.click();
        await tick();
        const opened = openArtifactWindow(ID);

        const second = mountCard(3);
        second.click();
        await tick();

        expect(get(coWebsites)).toHaveLength(1);
        expect(openArtifactWindow(ID)).toBe(opened);
        expect(get(opened!.version)).toBe(3);
        expect(sheet.bringOpenHereInFront).toHaveBeenCalledTimes(2);
    });

    describe("its line under the title", () => {
        /** Says which cards are on screen, as the browser's observer would. */
        let show: (visible: boolean) => void = () => undefined;
        const made = (number: number) => ({ number, createdAt: new Date().toISOString() });
        const page = (version: number) => ({ card: { ...card(version), kind: "page" } });

        beforeEach(() => {
            forgetVersionDates();
            api.fetchArtifactVersions.mockResolvedValue([made(2), made(1)]);
            vi.stubGlobal(
                "IntersectionObserver",
                class {
                    constructor(report: (entries: { isIntersecting: boolean }[]) => void) {
                        show = (visible) => report([{ isIntersecting: visible }]);
                    }
                    observe() {}
                    disconnect() {}
                }
            );
        });

        afterEach(() => vi.unstubAllGlobals());

        it("asks for the date only when the card is on screen, and reads or draws nothing of the page", async () => {
            mountCard(2, page(2));
            await tick();
            expect(api.fetchArtifactVersions).not.toHaveBeenCalled();

            show(true);
            await vi.waitFor(() => expect(target.textContent).toContain("chat.artifacts.cardUpdatedNow("));
            expect(api.fetchArtifactVersions).toHaveBeenCalledWith(ID, { kind: "nearby", ref: "bubble" });
            // Neither an opening (counted) nor the page's text, and nothing that could run
            expect(api.fetchArtifact).not.toHaveBeenCalled();
            expect(api.fetchArtifactCode).not.toHaveBeenCalled();
            expect(target.querySelector("iframe,img")).toBeNull();
        });

        it.each([
            ["may not open it", () => Promise.reject(new api.ArtifactRequestError(404, "not_found"))],
            ["is not shown that version", () => Promise.resolve([made(1)])],
        ])("says the version when this person %s", async (_, answer) => {
            api.fetchArtifactVersions.mockImplementation(answer);
            const button = mountCard(2, page(2));
            show(true);
            await vi.waitFor(() => expect(api.fetchArtifactVersions).toHaveBeenCalled());
            await tick();
            expect(button.textContent).toContain("Quests board");
            expect(button.textContent).toContain("chat.artifacts.cardVersion(");
        });

        it("names the maker of a pasted link's card, and asks nothing", async () => {
            const button = mountCard(2, { ...page(2), fromLink: true });
            show(true);
            await tick();
            expect(button.textContent).toContain("chat.artifacts.cardBy(");
            expect(api.fetchArtifactVersions).not.toHaveBeenCalled();
        });
    });
});
