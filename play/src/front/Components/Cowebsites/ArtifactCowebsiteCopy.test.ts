/* eslint-disable no-await-in-loop -- the tests wait for the screen to settle, one step after another */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, writable, type Writable } from "svelte/store";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

const api = vi.hoisted(() => ({
    fetchArtifact: vi.fn(),
    fetchArtifactCode: vi.fn(),
    copyArtifact: vi.fn(),
}));
const openArtifactFromCard = vi.hoisted(() => vi.fn());
const saveFile = vi.hoisted(() => vi.fn());
vi.mock("../../Artifacts/artifactDownload", async (importOriginal) => {
    const original = await importOriginal<Record<string, unknown>>();
    return { ...original, saveFile };
});
vi.mock("../../Stores/CoWebsiteStore", async (importOriginal) => {
    const original = await importOriginal<Record<string, unknown>>();
    const { writable } = await import("svelte/store");
    return { ...original, openHereFloatsStore: writable(true) };
});
vi.mock("../../Artifacts/openArtifact", () => ({ openArtifactFromCard }));
vi.mock("../../Artifacts/ArtifactApi", () => {
    class ArtifactRequestError extends Error {
        constructor(public readonly status: number, public readonly code: string) {
            super(code);
        }
    }
    return {
        ArtifactRequestError,
        artifactLink: (id: string) => `https://orbit.test/a/${id}`,
        fetchArtifact: api.fetchArtifact,
        fetchArtifactCode: api.fetchArtifactCode,
        fetchArtifactVersions: vi.fn(() => Promise.resolve([])),
        restoreArtifactVersion: vi.fn(),
        shareArtifact: vi.fn(),
        payOnArtifact: vi.fn(),
        copyArtifact: api.copyArtifact,
    };
});
vi.mock("../EmbedScreens/OpenHereRow.svelte", async () => ({
    default: (await import("./ArtifactTestStub.svelte")).default,
}));
vi.mock("../EmbedScreens/OpenHereItemIcon.svelte", async () => ({
    default: (await import("./ArtifactTestStub.svelte")).default,
}));
vi.mock("./FileViewer/CodeView.svelte", async () => ({ default: (await import("./ArtifactTestStub.svelte")).default }));

import { loadLocale } from "../../../i18n/i18n-util.sync";
import { setLocale } from "../../../i18n/i18n-svelte";
import { openHereCoveredStore, openHereTuckedStore } from "../../Stores/SideWindowInFrontStore";
import { coWebsites, openHereFloatsStore } from "../../Stores/CoWebsiteStore";
import { SimpleCoWebsite } from "../../WebRtc/CoWebsite/SimpleCoWebsite";
import { copySeen, savedCopyStore, tellCopySaved } from "../../Stores/SavedCopyStore";
import ArtifactCowebsiteComponent from "./ArtifactCowebsiteComponent.svelte";

function opened(copy: boolean, owner = false, kind = "markdown", hasMedia = false) {
    return {
        artifact: {
            id: "d1",
            title: "Quests board",
            kind,
            makerName: "Scout",
            version: 2,
            openScope: "chat",
            changeScope: "owner",
            chatKind: null,
            expiresAt: null,
        },
        version: {
            number: 2,
            summary: null,
            askedByName: null,
            sizeBytes: 10,
            createdAt: "2026-11-11T10:00:00.000Z",
            url: null,
            hasMedia,
        },
        you: { owner, change: false, manage: false, copy },
    };
}

const settle = async () => {
    for (let i = 0; i < 6; i++) await tick();
    await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });
    await tick();
};

const open = async (copy: boolean, owner = false, kind = "markdown", hasMedia = false) => {
    api.fetchArtifact.mockResolvedValue(opened(copy, owner, kind, hasMedia));
    api.fetchArtifactCode.mockResolvedValue({ version: { number: 2 }, content: "# Quests" });
    const cowebsite = {
        artifactId: "d1",
        chat: undefined,
        version: writable<number | undefined>(undefined),
        summary: writable({ title: "Quests board", kind, makerName: "Scout" }),
    };
    const target = document.createElement("div");
    document.body.appendChild(target);
    const view = new ArtifactCowebsiteComponent({
        target,
        props: { actualCowebsite: cowebsite as never, visible: true },
    });
    await settle();
    return { target, view };
};

type Shown = Awaited<ReturnType<typeof open>>["view"];

const floats = openHereFloatsStore as unknown as Writable<boolean>;
// The window the panel sits in says when Orbit, a menu or a card is over it
const orbit = (shown: boolean) => {
    openHereCoveredStore.set(shown);
};
// A phone held upright: the window is a sheet, which can be tucked into a row above the bar
const tuck = (away: boolean) => {
    floats.set(!away);
    coWebsites.removeAll();
    if (away) coWebsites.add(new SimpleCoWebsite(new URL("https://example.com"), false));
    openHereTuckedStore.set(away);
};

const byId = (target: HTMLElement, testId: string) => target.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

describe("Make a copy in the artifact window's More list", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        document.body.innerHTML = "";
        vi.clearAllMocks();
    });

    it("has no More for a guest, who cannot copy", async () => {
        const { target, view } = await open(false);
        expect(byId(target, "artifactVersions")).not.toBeNull();
        expect(byId(target, "artifactMore")).toBeNull();
        view.$destroy();
    });

    it("copies the version on show and opens the copy", async () => {
        api.copyArtifact.mockResolvedValue({
            id: "c1",
            title: "Quests board",
            version: 1,
            kind: "markdown",
            makerName: "Scout",
        });
        const { target, view } = await open(true);
        expect(byId(target, "artifactVersions")?.getAttribute("aria-label")).toBe("Versions");
        byId(target, "artifactMore")?.click();
        await settle();
        expect(byId(target, "artifactMakeCopy")?.textContent).toContain("Saved as your own");
        byId(target, "artifactMakeCopy")?.click();
        await vi.waitFor(() => expect(openArtifactFromCard).toHaveBeenCalledOnce());
        await settle();

        expect(api.copyArtifact).toHaveBeenCalledWith("d1", 2, undefined);
        expect(openArtifactFromCard).toHaveBeenCalledWith(
            { id: "c1", title: "Quests board", version: 1, kind: "markdown", maker: "Scout" },
            undefined
        );
        expect(byId(target, "artifactMoreMenu")).toBeNull();
        view.$destroy();
    });

    it.each([
        ["went on to another panel", (view: Shown) => view.$set({ visible: false })],
        ["opened Orbit over the window", () => orbit(true)],
        ["tucked the window away on a phone", () => tuck(true)],
    ])("does not take the screen when they %s, and keeps the copy a tap away", async (_how, moveOn) => {
        let answer: (copy: Record<string, unknown>) => void = () => undefined;
        api.copyArtifact.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                })
        );
        const { target, view } = await open(true);
        byId(target, "artifactMore")?.click();
        await settle();
        byId(target, "artifactMakeCopy")?.click();
        moveOn(view);
        await settle();
        answer({ id: "c1", title: "Quests board", version: 1, kind: "markdown", makerName: "Scout" });
        await settle();
        expect(openArtifactFromCard).not.toHaveBeenCalled();

        view.$set({ visible: true });
        orbit(false);
        tuck(false);
        await settle();
        expect(byId(target, "artifactCopyReady")?.textContent).toContain("Saved as your own");
        byId(target, "artifactOpenCopy")?.click();
        await vi.waitFor(() => expect(openArtifactFromCard).toHaveBeenCalledOnce());
        await settle();
        expect(byId(target, "artifactCopyReady")).toBeNull();
        view.$destroy();
    });

    it("says where the copy is, once, when the window was closed before it was ready", async () => {
        let answer: (copy: Record<string, unknown>) => void = () => undefined;
        api.copyArtifact.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                })
        );
        const { target, view } = await open(true);
        byId(target, "artifactMore")?.click();
        await settle();
        byId(target, "artifactMakeCopy")?.click();
        view.$destroy();
        answer({ id: "closed-1", title: "Quests board", version: 1, kind: "markdown", makerName: "Scout" });
        await settle();
        expect(openArtifactFromCard).not.toHaveBeenCalled();
        expect(get(savedCopyStore)?.id).toBe("closed-1");

        copySeen("closed-1");
        tellCopySaved({ id: "closed-1", title: "Quests board", version: 1, kind: "markdown", maker: "Scout" });
        expect(get(savedCopyStore)).toBeUndefined();
    });

    it("keeps offering a waiting copy when its window is closed without opening it", async () => {
        let answer: (copy: Record<string, unknown>) => void = () => undefined;
        api.copyArtifact.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                })
        );
        const { target, view } = await open(true);
        byId(target, "artifactMore")?.click();
        await settle();
        byId(target, "artifactMakeCopy")?.click();
        view.$set({ visible: false });
        await settle();
        answer({ id: "closed-2", title: "Quests board", version: 1, kind: "markdown", makerName: "Scout" });
        await settle();
        expect(get(savedCopyStore)).toBeUndefined();
        view.$destroy();
        expect(get(savedCopyStore)?.id).toBe("closed-2");
        savedCopyStore.set(undefined);
    });

    it("says images, songs and videos are left out only when the page has them beside it", async () => {
        const { target, view } = await open(true, false, "app", true);
        byId(target, "artifactMore")?.click();
        await settle();
        expect(byId(target, "artifactDownload")?.textContent).toContain("Images, songs and videos aren't included");
        view.$destroy();
    });

    it("says so when the copy could not be made, and can be tried again", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        api.copyArtifact.mockRejectedValueOnce(new Error("offline"));
        const { target, view } = await open(true);
        byId(target, "artifactMore")?.click();
        await settle();
        byId(target, "artifactMakeCopy")?.click();
        await settle();

        expect(byId(target, "artifactCopyMadeFailed")?.textContent).toContain("Could not make a copy");
        expect(byId(target, "artifactMakeCopy")?.hasAttribute("disabled")).toBe(false);
        expect(openArtifactFromCard).not.toHaveBeenCalled();
        view.$destroy();
    });

    it("still says so when the More list was closed while the copy was being made", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        let fail: (error: Error) => void = () => undefined;
        api.copyArtifact.mockImplementationOnce(
            () =>
                new Promise((_resolve, reject) => {
                    fail = reject;
                })
        );
        const { target, view } = await open(true);
        byId(target, "artifactMore")?.click();
        await settle();
        byId(target, "artifactMakeCopy")?.click();
        byId(target, "artifactMore")?.click();
        await settle();
        fail(new Error("offline"));
        await settle();

        expect(byId(target, "artifactMoreMenu")).toBeNull();
        expect(byId(target, "artifactDownloadNote")?.textContent).toContain("Could not make a copy");
        view.$destroy();
    });

    it("keeps Download in the header for a guest, and in More for a signed-in person", async () => {
        const guest = await open(false);
        expect(byId(guest.target, "artifactDownload")).not.toBeNull();
        guest.view.$destroy();
        document.body.innerHTML = "";

        const { target, view } = await open(true, true);
        expect(byId(target, "artifactDownload")).toBeNull();
        byId(target, "artifactMore")?.click();
        await settle();
        expect(byId(target, "artifactDownload")?.textContent).toContain("Quests board.md");
        // The owner can also send it on, so the choices take the More list's place
        byId(target, "artifactDownload")?.click();
        await settle();
        expect(byId(target, "artifactMoreMenu")).toBeNull();
        expect(byId(target, "artifactDownloadMenu")).not.toBeNull();
        view.$destroy();
    });

    it.each(["app", "page"])(
        "downloads a %s as an HTML file from More, saying it runs outside Universe",
        async (kind) => {
            const { target, view } = await open(true, false, kind);
            byId(target, "artifactMore")?.click();
            await settle();
            expect(byId(target, "artifactDownload")?.textContent).toContain("Quests board.html");
            expect(byId(target, "artifactDownload")?.textContent).toContain("Some things may not work");
            api.fetchArtifactCode.mockResolvedValue({ version: { number: 2 }, content: "<h1>مهام</h1>" });
            byId(target, "artifactDownload")?.click();
            await vi.waitFor(() => expect(saveFile).toHaveBeenCalledOnce());
            const [blob, name] = saveFile.mock.calls[0] as [Blob, string];
            expect(name).toBe("Quests board.html");
            expect(blob.type).toBe("text/html;charset=utf-8");
            // The text and three bytes more: the mark that makes a browser read it as UTF-8 from the disk
            expect(blob.size).toBe(new TextEncoder().encode("<h1>مهام</h1>").length + 3);
            expect(byId(target, "artifactMoreMenu")).toBeNull();
            view.$destroy();
        }
    );

    it("says so when a page's file could not be made", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const { target, view } = await open(true, false, "app");
        byId(target, "artifactMore")?.click();
        await settle();
        api.fetchArtifactCode.mockRejectedValueOnce(new Error("offline"));
        byId(target, "artifactDownload")?.click();
        await settle();
        expect(byId(target, "artifactDownloadNote")?.textContent).toContain("Could not make");
        expect(saveFile).not.toHaveBeenCalled();
        view.$destroy();
    });
});
