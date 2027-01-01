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
    fetchArtifactPicture: vi.fn(),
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
const blocks = vi.hoisted(() => ({ list: new Set<string>(), changed: [] as (() => void)[] }));
vi.mock("../../../src/front/WebRtc/BlackListManager", async () => {
    const { Observable } = await import("rxjs");
    const changes = new Observable<void>((subscriber) => {
        blocks.changed.push(() => subscriber.next());
    });
    return {
        blackListManager: {
            isBlackListed: (uuid: string) => blocks.list.has(uuid),
            onBlockStream: changes,
            onUnBlockStream: changes,
        },
    };
});

const account = vi.hoisted(() => ({ token: "amal" }));
vi.mock("../../../src/front/Connection/LocalUserStore", () => ({
    localUserStore: { getAuthToken: () => account.token },
}));

import ArtifactCardView from "../../../src/front/Artifacts/ArtifactCardView.svelte";
import {
    forgetVersionPictures,
    PICTURE_KEPT_MS,
    PICTURE_RETRY_MS,
    PICTURES_KEPT,
    versionPicture,
} from "../../../src/front/Artifacts/versionPicture";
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
        // jsdom cannot say what is on screen, so a card asks for its picture at once
        api.fetchArtifactPicture.mockResolvedValue({ createdAt: new Date().toISOString(), picture: null });
        forgetVersionPictures();
        coWebsites.empty();
        account.token = "amal";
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

    it("says a version newer than the published one is not published, and asks again once that changes", async () => {
        api.fetchArtifactPicture.mockResolvedValue({
            createdAt: new Date().toISOString(),
            picture: null,
            newer: true,
        });
        const button = mountCard(3);
        await vi.waitFor(() => expect(button.textContent).toContain("chat.artifacts.cardNotPublished()"));

        // Published: the card on screen asks again by itself
        api.fetchArtifactPicture.mockResolvedValue({ createdAt: new Date().toISOString(), picture: null });
        forgetVersionPictures();
        await vi.waitFor(() => expect(button.textContent).toContain("chat.artifacts.cardUpdatedNow("));
    });

    it("only the latest card on screen calls its version new", async () => {
        api.fetchArtifactPicture.mockResolvedValue({
            createdAt: new Date().toISOString(),
            picture: null,
            newer: true,
        });
        const of = (version: number) => ({ card: { ...card(version), id: "fixed-page" } });
        const older = mountCard(6, of(6));
        await vi.waitFor(() => expect(older.textContent).toContain("chat.artifacts.cardNotPublished()"));
        const latest = mountCard(7, of(7));
        await vi.waitFor(() => expect(latest.textContent).toContain("chat.artifacts.cardNotPublished()"));
        expect(older.textContent).not.toContain("chat.artifacts.cardNotPublished()");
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

    describe("its picture and the line under the title", () => {
        /** Says which cards are on screen, as the browser's observer would. */
        let reportVisibility: ((visible: boolean) => void) | undefined;
        async function show(visible: boolean) {
            // The observer is installed when the mounted cover's reader is ready.
            await vi.dynamicImportSettled();
            expect(reportVisibility).toBeDefined();
            reportVisibility?.(visible);
            await vi.dynamicImportSettled();
        }
        const PICTURE = "https://files.example/a/.card.webp";
        const made = (picture: string | null = PICTURE) => ({ createdAt: new Date().toISOString(), picture });
        const page = (version: number) => ({ card: { ...card(version), kind: "page" } });
        const image = () => target.querySelector<HTMLImageElement>('[data-testid="artifactCardPicture"]');
        /** Whether the card is the large one, with a place for its picture. */
        const open = () => target.querySelector(".cover:not(.blocked)") !== null;
        const loads = () => {
            image()?.dispatchEvent(new Event("load"));
            return tick();
        };
        const CHAT = { kind: "nearby", ref: "bubble" };

        beforeEach(() => {
            forgetVersionPictures();
            reportVisibility = undefined;
            api.fetchArtifactPicture.mockResolvedValue(made());
            vi.stubGlobal(
                "IntersectionObserver",
                class {
                    constructor(report: (entries: { isIntersecting: boolean }[]) => void) {
                        reportVisibility = (visible) => report([{ isIntersecting: visible }]);
                    }
                    observe() {}
                    disconnect() {}
                }
            );
        });

        afterEach(() => {
            vi.unstubAllGlobals();
            vi.useRealTimers();
        });

        it("keeps its picture and line while it asks again", async () => {
            api.fetchArtifactPicture.mockResolvedValue({ ...made(), newer: true });
            // Its own page: another test's later card of the same page would take the line away
            const button = mountCard(2, { card: { ...page(2).card, id: "kept-page" } });
            await show(true);
            await vi.waitFor(() => expect(image()?.getAttribute("src")).toBe(PICTURE));
            await vi.waitFor(() => expect(button.textContent).toContain("chat.artifacts.cardNotPublished()"));

            api.fetchArtifactPicture.mockReturnValue(new Promise(() => {}));
            api.fetchArtifactPicture.mockClear();
            forgetVersionPictures();
            await tick();
            await show(true);
            await vi.waitFor(() => expect(api.fetchArtifactPicture).toHaveBeenCalled());
            expect(image()?.getAttribute("src")).toBe(PICTURE);
            expect(button.textContent).toContain("chat.artifacts.cardNotPublished()");
        });

        it("keeps the place given back while a card with no picture asks again", async () => {
            api.fetchArtifactPicture.mockResolvedValue(made(null));
            vi.useFakeTimers();
            mountCard(2, page(2));
            await show(true);
            await vi.advanceTimersByTimeAsync(45_000);
            const cover = () => target.querySelector(".cover");
            expect(cover()?.classList.contains("none")).toBe(true);

            forgetVersionPictures();
            await tick();
            expect(cover()?.classList.contains("none")).toBe(true);
            await show(true);
            await vi.advanceTimersByTimeAsync(100);
            expect(cover()?.classList.contains("none")).toBe(true);
        });

        it("asks only when the card is on screen, then shows Orbit's image and reads or runs nothing", async () => {
            mountCard(2, page(2));
            await tick();
            expect(api.fetchArtifactPicture).not.toHaveBeenCalled();
            expect(open()).toBe(true);

            await show(true);
            await vi.waitFor(() => expect(image()?.getAttribute("src")).toBe(PICTURE));
            // Reserve space before the image arrives, so messages never jump.
            expect(open()).toBe(true);
            await loads();
            expect(open()).toBe(true);
            expect(api.fetchArtifactPicture).toHaveBeenCalledWith(ID, 2, CHAT);
            expect(target.textContent).toContain("chat.artifacts.cardUpdatedNow(");
            // Neither an opening (counted) nor the page's text, and nothing that could run
            expect(api.fetchArtifact).not.toHaveBeenCalled();
            expect(api.fetchArtifactCode).not.toHaveBeenCalled();
            expect(target.querySelector("iframe")).toBeNull();
        });

        it.each([
            ["has none", null],
            ["is not at a web address", "javascript:alert(1)"],
        ])("is a plain card when the version %s", async (_, picture) => {
            api.fetchArtifactPicture.mockResolvedValue(made(picture));
            mountCard(2, page(2));
            await show(true);
            await vi.waitFor(() => expect(target.textContent).toContain("chat.artifacts.cardUpdatedNow("));
            expect(image()).toBeNull();
        });

        it("keeps the same reserved space while a picture is being made", async () => {
            let answer: (value: unknown) => void = () => undefined;
            api.fetchArtifactPicture.mockReturnValue(
                new Promise((done) => {
                    answer = done;
                })
            );
            mountCard(2, { ...page(2), fromLink: true });
            await show(true);
            await vi.waitFor(() => expect(api.fetchArtifactPicture).toHaveBeenCalled());
            expect(open()).toBe(true);
            answer(made(null));
            await vi.waitFor(() => expect(target.textContent).toContain("chat.artifacts.cardBy("));
            expect(open()).toBe(true);
        });

        it("keeps the picture's place while a newer version's picture is on its way", async () => {
            mountCard(1, page(1));
            await show(true);
            await vi.waitFor(() => expect(image()).not.toBeNull());
            await loads();

            let answer: (value: unknown) => void = () => undefined;
            api.fetchArtifactPicture.mockReturnValue(
                new Promise((done) => {
                    answer = done;
                })
            );
            (component as unknown as { $set(props: Record<string, unknown>): void }).$set(page(2));
            await tick();
            expect(image()).toBeNull();
            expect(open()).toBe(true);
            answer(made(null));
            await vi.waitFor(() => expect(open()).toBe(true));
        });

        it("is a plain card when the image will not load", async () => {
            mountCard(2, page(2));
            await show(true);
            await vi.waitFor(() => expect(image()).not.toBeNull());
            image()?.dispatchEvent(new Event("error"));
            await tick();
            expect(image()).toBeNull();
        });

        it.each(["refused", "broken"])(
            "gives the picture's place back when it is %s, and stays that way",
            async (how) => {
                if (how === "refused")
                    api.fetchArtifactPicture.mockRejectedValue(new api.ArtifactRequestError(404, "not_found"));
                const settled = () => target.querySelector(".cover.none") !== null;
                mountCard(2, page(2));
                await show(true);
                if (how === "broken") {
                    await vi.waitFor(() => expect(image()).not.toBeNull());
                    expect(settled()).toBe(false);
                    image()?.dispatchEvent(new Event("error"));
                }
                await vi.waitFor(() => expect(settled()).toBe(true));
                await show(false);
                await show(true);
                await tick();
                expect(settled()).toBe(true);
            }
        );

        it("says the version when this person may not see it", async () => {
            api.fetchArtifactPicture.mockRejectedValue(new api.ArtifactRequestError(404, "not_found"));
            const button = mountCard(2, page(2));
            await show(true);
            await vi.waitFor(() => expect(api.fetchArtifactPicture).toHaveBeenCalled());
            await tick();
            expect(image()).toBeNull();
            expect(button.textContent).toContain("Quests board");
            expect(button.textContent).toContain("chat.artifacts.cardVersion(");
        });

        it("keeps the newer version's picture when an older answer arrives late", async () => {
            let older: (value: unknown) => void = () => undefined;
            api.fetchArtifactPicture.mockImplementationOnce(
                () =>
                    new Promise((done) => {
                        older = done;
                    })
            );
            mountCard(1, page(1));
            await show(true);
            await vi.waitFor(() => expect(api.fetchArtifactPicture).toHaveBeenCalledTimes(1));
            (component as unknown as { $set(props: Record<string, unknown>): void }).$set(page(2));
            await tick();
            await show(true);
            await vi.waitFor(() => expect(image()?.getAttribute("src")).toBe(PICTURE));

            older(made("https://files.example/a/older.webp"));
            await new Promise<void>((done) => {
                setTimeout(done, 0);
            });
            await tick();
            expect(image()?.getAttribute("src")).toBe(PICTURE);
            expect(target.textContent).toContain("chat.artifacts.cardUpdatedNow(");
        });

        it("never shows one artifact's picture on another at the same version", async () => {
            mountCard(2, page(2));
            await show(true);
            await vi.waitFor(() => expect(image()?.getAttribute("src")).toBe(PICTURE));

            // The message was edited to another artifact while this card stayed up
            api.fetchArtifactPicture.mockReturnValue(
                new Promise(() => {
                    // Never answers
                })
            );
            (component as unknown as { $set(props: Record<string, unknown>): void }).$set({
                card: { ...card(2), id: "7c9e6679-7425-40de-944b-e07fc1f90ae7", kind: "page" },
            });
            await tick();
            expect(image()).toBeNull();
            expect(target.textContent).toContain("chat.artifacts.cardVersion(");
        });

        it("asks again for whoever signed in since, and never hands them the last account's answer", async () => {
            api.fetchArtifactPicture.mockRejectedValueOnce(new api.ArtifactRequestError(404, "not_found"));
            expect(await versionPicture(ID, 2, undefined)).toBeUndefined();
            expect(await versionPicture(ID, 2, undefined)).toBeUndefined();
            expect(api.fetchArtifactPicture).toHaveBeenCalledTimes(1);

            account.token = "sara";
            expect((await versionPicture(ID, 2, undefined))?.picture).toBe(PICTURE);
            expect(api.fetchArtifactPicture).toHaveBeenCalledTimes(2);
        });

        it("does not ask a second time under another account", async () => {
            vi.useFakeTimers();
            api.fetchArtifactPicture.mockRejectedValueOnce(new Error("offline"));
            const answer = versionPicture(ID, 2, undefined);
            account.token = "sara";
            await vi.advanceTimersByTimeAsync(PICTURE_RETRY_MS);
            expect(await answer).toBeUndefined();
            expect(api.fetchArtifactPicture).toHaveBeenCalledTimes(1);
        });

        it("asks once more when the question did not get through", async () => {
            vi.useFakeTimers();
            api.fetchArtifactPicture.mockRejectedValueOnce(new api.ArtifactRequestError(429, "too_many_requests"));
            mountCard(2, page(2));
            await show(true);
            await vi.advanceTimersByTimeAsync(PICTURE_RETRY_MS);
            expect(api.fetchArtifactPicture).toHaveBeenCalledTimes(2);
            expect(image()?.getAttribute("src")).toBe(PICTURE);
        });

        it("is a plain card after two misses, and asks again the next time it is on screen", async () => {
            vi.useFakeTimers();
            api.fetchArtifactPicture.mockRejectedValue(new Error("offline"));
            mountCard(2, page(2));
            await show(true);
            await vi.advanceTimersByTimeAsync(PICTURE_RETRY_MS);
            expect(image()).toBeNull();
            expect(api.fetchArtifactPicture).toHaveBeenCalledTimes(2);

            api.fetchArtifactPicture.mockResolvedValue(made());
            await show(false);
            await tick();
            await show(true);
            await vi.advanceTimersByTimeAsync(0);
            expect(image()?.getAttribute("src")).toBe(PICTURE);
        });

        it("asks at once in a browser that cannot say what is on screen", async () => {
            vi.stubGlobal("IntersectionObserver", undefined);
            mountCard(2, page(2));
            await vi.waitFor(() => expect(image()?.getAttribute("src")).toBe(PICTURE));
        });

        it("asks again after a few minutes", async () => {
            vi.useFakeTimers({ toFake: ["Date"] });
            mountCard(2, page(2));
            await show(true);
            await vi.waitFor(() => expect(image()).not.toBeNull());
            api.fetchArtifactPicture.mockResolvedValue(made(null));
            vi.setSystemTime(Date.now() + PICTURE_KEPT_MS + 1);
            await show(false);
            await tick();
            await show(true);
            await vi.waitFor(() => expect(image()).toBeNull());
            expect(api.fetchArtifactPicture).toHaveBeenCalledTimes(2);
        });

        it("names the maker under a pasted link's page, with its picture", async () => {
            const button = mountCard(2, { ...page(2), fromLink: true });
            await show(true);
            await vi.waitFor(() => expect(image()).not.toBeNull());
            expect(button.textContent).toContain("chat.artifacts.cardBy(");
        });

        it("shows no picture from a blocked sender, and shows it once they are unblocked", async () => {
            blocks.list.add("sender");
            mountCard(2, { ...page(2), senderUuid: "sender" });
            await show(true);
            await vi.waitFor(() => expect(target.textContent).toContain("chat.artifacts.cardUpdatedNow("));
            expect(image()).toBeNull();
            expect(open()).toBe(false);

            blocks.list.clear();
            blocks.changed.forEach((changed) => changed());
            await vi.waitFor(() => expect(image()).not.toBeNull());
        });

        it("keeps only so many answers, letting the longest ago asked go", async () => {
            const versions = Array.from({ length: PICTURES_KEPT + 1 }, (_, at) => at + 1);
            await Promise.all(versions.map((version) => versionPicture(ID, version, undefined)));
            api.fetchArtifactPicture.mockClear();
            await versionPicture(ID, PICTURES_KEPT + 1, undefined);
            expect(api.fetchArtifactPicture).not.toHaveBeenCalled();
            await versionPicture(ID, 1, undefined);
            expect(api.fetchArtifactPicture).toHaveBeenCalledTimes(1);
        });

        it("shows the exact version of a pasted document", async () => {
            mountCard(2, { card: { ...card(2), kind: "markdown" }, fromLink: true });
            await show(true);
            await vi.waitFor(() => expect(image()?.getAttribute("src")).toBe(PICTURE));
            expect(api.fetchArtifactPicture).toHaveBeenCalledWith(ID, 2, CHAT);
        });

        it("asks for a pending picture at 3, 10 and 30 seconds and then rests", async () => {
            vi.useFakeTimers();
            api.fetchArtifactPicture.mockResolvedValue({ ...made(null), pictures: { card: null, clip: null } });
            mountCard(2);
            await show(true);
            await vi.advanceTimersByTimeAsync(2999);
            expect(api.fetchArtifactPicture).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1);
            expect(api.fetchArtifactPicture).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(7000);
            expect(api.fetchArtifactPicture).toHaveBeenCalledTimes(3);
            await vi.advanceTimersByTimeAsync(20000);
            expect(api.fetchArtifactPicture).toHaveBeenCalledTimes(4);
            await vi.advanceTimersByTimeAsync(60000);
            expect(api.fetchArtifactPicture).toHaveBeenCalledTimes(4);
        });

        it("never polls a hidden card and prefers the new card to the old field", async () => {
            vi.useFakeTimers();
            api.fetchArtifactPicture.mockResolvedValueOnce(made(null));
            mountCard(2);
            await show(true);
            await vi.advanceTimersByTimeAsync(2000);
            await show(false);
            await vi.advanceTimersByTimeAsync(60000);
            expect(api.fetchArtifactPicture).toHaveBeenCalledTimes(1);
            const privateCard = "data:image/webp;base64,AA==";
            api.fetchArtifactPicture.mockResolvedValueOnce({ ...made(), pictures: { card: privateCard, clip: null } });
            await show(true);
            await vi.advanceTimersByTimeAsync(0);
            expect(image()?.getAttribute("src")).toBe(privateCard);
            expect(image()?.getAttribute("width")).toBe("740");
            expect(image()?.getAttribute("height")).toBe("444");
        });
    });
});
