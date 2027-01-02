import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import { get, readable } from "svelte/store";
import type * as DiscoverState from "../../../src/front/Artifacts/Discover/shareState";

vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount } = await import("svelte/internal");
    return { ...svelte, onMount };
});

const api = vi.hoisted(() => {
    class ArtifactRequestError extends Error {
        constructor(public readonly status: number, public readonly code: string) {
            super(code);
        }
    }
    return {
        ArtifactRequestError,
        fetchArtifact: vi.fn(),
        fetchArtifactPicture: vi.fn().mockResolvedValue({ picture: null, createdAt: "today" }),
        reportArtifactRender: vi.fn(),
        fetchArtifactVersions: vi.fn(),
        fetchArtifactCode: vi.fn(),
        restoreArtifactVersion: vi.fn(),
        shareArtifact: vi.fn(),
        publishArtifact: vi.fn(),
        unpublishArtifact: vi.fn(),
        payOnArtifact: vi.fn(),
        post: vi.fn(),
        artifactLink: (id: string) => `https://orbit.test/a/${id}`,
    };
});
vi.mock("../../../src/front/Artifacts/ArtifactApi", () => api);
// Discover as the window finds it: nothing is listed, and turning it off is confirmed. Its client is handed in, because the
// window would load the real one beside the made-up Orbit when two of its questions go at once
vi.mock("../../../src/front/Artifacts/Discover/shareState", async (importOriginal) => {
    const real = await importOriginal<typeof DiscoverState>();
    const shelf = { chosen: null, source: null, maker: { state: "unanswered", shelfId: null }, auto: null, lock: null };
    const off = { itemId: null, state: "off" as const, on: false, version: null, reason: null, shelf };
    const client = {
        getDiscoverStatus: () => Promise.resolve({ discover: off }),
        setDiscover: () => Promise.resolve({ discover: off }),
        getShelves: () => Promise.resolve([]),
        requestReview: () => Promise.resolve({ requested: true as const }),
    };
    return { ...real, discoverShare: (id: string) => real.discoverShare(id, () => Promise.resolve(client as never)) };
});
// The window reads whether the person is signed in (for the guest receipt line); the real store needs the browser's env
vi.mock("../../../src/front/Connection/LocalUserStore", () => ({
    localUserStore: { isLogged: vi.fn(() => false), getAuthToken: () => "owner" },
}));
// Who is in the nearby chat with you now, as the Share menu names them
const nearby = vi.hoisted(() => ({ nearbyPeopleNames: vi.fn() }));
vi.mock("../../../src/front/Artifacts/nearbyPeople", () => nearby);
// Every text is the key it comes from, so the test reads the parts by their test ids.
vi.mock("../../../src/i18n/i18n-svelte", () => {
    const deep = (): unknown => new Proxy(() => "", { get: () => deep() });
    return { default: readable(deep()), locale: readable("en") };
});

import * as renderObserver from "../../../src/front/Artifacts/artifactRender";
import ArtifactCowebsiteComponent from "../../../src/front/Components/Cowebsites/ArtifactCowebsiteComponent.svelte";
import { ArtifactCoWebsite } from "../../../src/front/WebRtc/CoWebsite/ArtifactCoWebsite";
import { chatOwnSheetHeightStore } from "../../../src/front/Chat/ChatSheetStore";
import { windowSize } from "../../../src/front/Stores/CoWebsiteStore";
import { openHereRoomRequestStore, openHereShareOpenStore } from "../../../src/front/Stores/OpenHereSheetStore";
import { heldAddress } from "./heldAddress";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

function opened(
    number: number,
    latest = 3,
    kind = "app",
    owner = true,
    chatKind: string | null = "nearby",
    inChat = true
) {
    return {
        artifact: {
            id: ID,
            title: "Quests board",
            kind,
            makerName: "Scout",
            version: latest,
            openScope: "chat",
            changeScope: "owner",
            chatKind,
            expiresAt: null,
        },
        version: {
            number,
            summary: null,
            askedByName: null,
            sizeBytes: 10,
            createdAt: "2026-10-26T10:00:00Z",
            url: `https://artifacts.test/v${number}.html`,
        },
        you: { owner, change: owner, manage: owner, copy: true, inChat },
    };
}

function byTestId(id: string): HTMLElement | null {
    return document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

// Orbit as the window asks it, path by path: no team Library, no shelves, and nothing listed on Discover
function orbit(path: string) {
    if (path === "discover/shelves") return Promise.resolve({ shelves: [] });
    if (path.endsWith("/panel")) return Promise.resolve({ teams: [] });
    return Promise.reject(new api.ArtifactRequestError(404, "not_found"));
}

describe("the artifact window", () => {
    let target: HTMLElement;
    let component: { $destroy(): void } | undefined;

    beforeEach(() => {
        vi.clearAllMocks();
        api.post.mockImplementation(orbit);
        nearby.nearbyPeopleNames.mockReturnValue(readable(["Laura", "Sam", "Omar"]));
        target = document.createElement("div");
        document.body.appendChild(target);
    });

    afterEach(() => {
        component?.$destroy();
        component = undefined;
        target.remove();
    });

    function mountWindow(version?: number, kind: "app" | "markdown" = "app", visible = true) {
        const website = new ArtifactCoWebsite(
            ID,
            { kind: "nearby", ref: "bubble" },
            { title: "Quests board", kind, makerName: "Scout" },
            version
        );
        component = new ArtifactCowebsiteComponent({ target, props: { actualCowebsite: website, visible } });
        return website;
    }

    it.each([
        ["a link someone followed", true, "This page isn’t available. It may have been removed or not shared with you"],
        ["their own list or calendar", false, "cantOpen"],
    ])("says why a page does not open from %s", async (_from, fromLink, words) => {
        api.fetchArtifact.mockRejectedValue(new api.ArtifactRequestError(404, "not_found"));
        const website = new ArtifactCoWebsite(
            ID,
            undefined,
            { title: "Quests board", kind: "app", makerName: "Scout" },
            undefined
        );
        website.fromLink = fromLink;
        component = new ArtifactCowebsiteComponent({ target, props: { actualCowebsite: website, visible: true } });
        await vi.waitFor(() => expect(byTestId("artifactFailed")).not.toBeNull());
        const shown = byTestId("artifactFailed")?.textContent;
        if (words === "cantOpen") {
            expect(shown).not.toContain("shared with you");
            expect(shown).not.toContain("Ask the person who sent it");
        } else expect(shown).toContain(words);
    });

    it("opens the version asked for in a locked frame, with no note when it is the latest", async () => {
        api.fetchArtifact.mockResolvedValue(opened(3));
        const website = mountWindow(3);
        await vi.waitFor(() => expect(byTestId("artifactFrame")).not.toBeNull());

        const frame = byTestId("artifactFrame") as HTMLIFrameElement;
        // A tapped link opens in a new tab as the other site itself; the frame never gets the game's origin or its tab
        // The holder alone keeps the game's origin (see artifactHolder); the artifact's frame inside does not
        expect(frame.getAttribute("sandbox")).toBe(
            "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-same-origin"
        );
        expect(heldAddress(frame)).toBe("https://artifacts.test/v3.html");
        expect(byTestId("artifactOldNote")).toBeNull();
        expect(api.fetchArtifact).toHaveBeenCalledTimes(1);
        expect(api.fetchArtifact).toHaveBeenCalledWith(ID, { kind: "nearby", ref: "bubble" }, 3, "window");
        let shown: number | undefined;
        website.version.subscribe((value) => (shown = value))();
        expect(shown).toBe(3);
    });

    it("writes the latest version back when it was opened without one", async () => {
        api.fetchArtifact.mockResolvedValue(opened(3));
        const website = mountWindow();
        await vi.waitFor(() => expect(byTestId("artifactFrame")).not.toBeNull());
        let shown: number | undefined;
        website.version.subscribe((value) => (shown = value))();
        expect(shown).toBe(3);
        await tick();
        expect(api.fetchArtifact).toHaveBeenCalledTimes(1);
    });

    it("opens an earlier version once, with the note, and goes back to the latest", async () => {
        api.fetchArtifact.mockImplementation((_id: string, _chat: unknown, version?: number) =>
            Promise.resolve(opened(version ?? 3))
        );
        const website = mountWindow(3);
        await vi.waitFor(() => expect(byTestId("artifactFrame")).not.toBeNull());

        website.version.set(1);
        await vi.waitFor(() => expect(byTestId("artifactOldNote")).not.toBeNull());
        expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v1.html");
        expect(api.fetchArtifact).toHaveBeenCalledTimes(2);

        byTestId("artifactOldNote")?.querySelector<HTMLButtonElement>("button")?.click();
        await vi.waitFor(() => expect(byTestId("artifactOldNote")).toBeNull());
        expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v3.html");
        expect(api.fetchArtifact).toHaveBeenCalledTimes(3);
    });

    it("keeps the version on show when another one cannot be opened, and still opens it again", async () => {
        api.fetchArtifact.mockResolvedValueOnce(opened(3));
        const website = mountWindow(3);
        await vi.waitFor(() => expect(byTestId("artifactFrame")).not.toBeNull());

        api.fetchArtifact.mockRejectedValueOnce(new api.ArtifactRequestError(404, "version_not_found"));
        website.version.set(1);
        await vi.waitFor(() => expect(byTestId("artifactSwitchFailed")).not.toBeNull());
        expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v3.html");
        let shown: number | undefined;
        website.version.subscribe((value) => (shown = value))();
        expect(shown).toBe(3);

        api.fetchArtifact.mockResolvedValueOnce(opened(1));
        website.version.set(1);
        await vi.waitFor(() => expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v1.html"));
        expect(byTestId("artifactSwitchFailed")).toBeNull();
    });

    it("drops an opening that is still on its way when the version on show is chosen again", async () => {
        api.fetchArtifact.mockResolvedValueOnce(opened(3));
        const website = mountWindow(3);
        await vi.waitFor(() => expect(byTestId("artifactFrame")).not.toBeNull());

        let arrive: (value: unknown) => void = () => undefined;
        api.fetchArtifact.mockReturnValueOnce(
            new Promise((resolve) => {
                arrive = resolve;
            })
        );
        website.version.set(1);
        await tick();
        website.version.set(3);
        await tick();
        arrive(opened(1));
        await new Promise((resolve) => {
            setTimeout(resolve, 20);
        });

        let shown: number | undefined;
        website.version.subscribe((value) => (shown = value))();
        expect(shown).toBe(3);
        expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v3.html");
        expect(byTestId("artifactVersions")).not.toBeNull();
    });

    it.each(["app", "svg"])("reporting a render for %s listens only to its host element", async (kind) => {
        const loaded = vi.fn();
        const said = vi.fn();
        const observe = vi
            .spyOn(renderObserver, "observeArtifactRender")
            .mockReturnValue({ loaded, said, document: vi.fn() });
        try {
            const renderToken = "test_receipt.signature";
            api.fetchArtifact.mockResolvedValue({ ...opened(1, 1, kind, false), renderToken });
            mountWindow(1);
            const node = await vi.waitFor(() => {
                const found = target.querySelector(
                    kind === "app" ? 'iframe[data-testid="artifactFrame"]' : "img.drawing"
                );
                if (!found) throw new Error("waiting for the App");
                return found;
            });
            expect(observe).toHaveBeenCalledOnce();
            expect(target.innerHTML).not.toContain(renderToken);
            const message = new MessageEvent("message", { data: { type: "render", renderToken } });
            window.dispatchEvent(message);
            expect(loaded).not.toHaveBeenCalled();
            node.dispatchEvent(new Event("load"));
            // A picture's load is its drawing. A page says so itself, and the window hands on what it hears
            expect(loaded).toHaveBeenCalledTimes(kind === "svg" ? 1 : 0);
            expect(said).toHaveBeenCalledWith(message, kind === "app" ? node : undefined);
        } finally {
            observe.mockRestore();
        }
    });

    // The page is inside a holder frame: what the window hears from that frame is the page's note that it is drawn
    it("counts an HTML page once, when the frame on show says it is drawn, and never a frame that has left", async () => {
        vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
            width: 200,
            height: 100,
            top: 0,
            left: 0,
            right: 200,
            bottom: 100,
        } as DOMRect);
        try {
            const renderToken = "test_receipt.signature";
            api.fetchArtifact.mockResolvedValue({ ...opened(1, 1, "app", false), renderToken });
            mountWindow(1);
            const frame = await vi.waitFor(() => {
                const found = target.querySelector<HTMLIFrameElement>('iframe[data-testid="artifactFrame"]');
                if (!found?.contentWindow) throw new Error("waiting for the App");
                return found;
            });
            const say = (source: MessageEventSource | null) =>
                window.dispatchEvent(
                    new MessageEvent("message", { data: { universe: "universe-artifact-drawn" }, source })
                );
            say(window);
            await new Promise<void>((resolve) => {
                setTimeout(resolve, 50);
            });
            expect(api.reportArtifactRender).not.toHaveBeenCalled();
            say(frame.contentWindow);
            await vi.waitFor(() => expect(api.reportArtifactRender).toHaveBeenCalledWith(ID, renderToken));
            // A redraw later is not a second open
            say(frame.contentWindow);
            await new Promise<void>((resolve) => {
                setTimeout(resolve, 50);
            });
            expect(api.reportArtifactRender).toHaveBeenCalledTimes(1);
        } finally {
            vi.restoreAllMocks();
        }
    });

    describe("reporting a document render", () => {
        const renderToken = "test_receipt.signature";
        const answer = { ...opened(1, 1, "markdown", false), renderToken };
        beforeEach(() => {
            vi.useFakeTimers();
            vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
                width: 200,
                height: 100,
                top: 0,
                left: 0,
                right: 200,
                bottom: 100,
            } as DOMRect);
            api.fetchArtifact.mockResolvedValue(answer);
            api.fetchArtifactCode.mockResolvedValue({ version: answer.version, content: "# Example" });
        });
        afterEach(() => {
            vi.useRealTimers();
            vi.restoreAllMocks();
        });

        it("waits for text to reach the window without sending the receipt to the document", async () => {
            let finish!: (value: unknown) => void;
            api.fetchArtifactCode.mockReturnValueOnce(
                new Promise((resolve) => {
                    finish = resolve;
                })
            );
            mountWindow(1, "markdown");
            await vi.advanceTimersByTimeAsync(100);
            expect(api.reportArtifactRender).not.toHaveBeenCalled();
            finish({ version: answer.version, content: "# Example" });
            await vi.advanceTimersByTimeAsync(100);
            expect(byTestId("artifactDocument")?.textContent).toContain("Example");
            expect(target.innerHTML).not.toContain(renderToken);
            expect(api.reportArtifactRender).toHaveBeenCalledTimes(1);
            expect(api.reportArtifactRender).toHaveBeenCalledWith(ID, renderToken);
        });

        it("ignores a preload even if the answer mistakenly carries a receipt", async () => {
            mountWindow(1, "markdown", false);
            await vi.advanceTimersByTimeAsync(100);
            expect(api.fetchArtifact.mock.calls[0][3]).toBe("lookup");
            expect(api.reportArtifactRender).not.toHaveBeenCalled();
        });

        it("ignores a retry even when it succeeds", async () => {
            api.fetchArtifact.mockRejectedValueOnce(new api.ArtifactRequestError(0, "offline"));
            mountWindow(1, "markdown");
            await vi.advanceTimersByTimeAsync(100);
            target.querySelector<HTMLButtonElement>('[role="alert"] button')?.click();
            await vi.advanceTimersByTimeAsync(100);
            expect(api.fetchArtifact.mock.calls[1][3]).toBe("lookup");
            expect(byTestId("artifactDocument")?.textContent).toContain("Example");
            expect(api.reportArtifactRender).not.toHaveBeenCalled();
        });

        it("ignores a failed document and a second attempt to fetch its text", async () => {
            vi.spyOn(console, "warn").mockImplementation(() => undefined);
            api.fetchArtifactCode.mockRejectedValueOnce(new Error("offline"));
            mountWindow(1, "markdown");
            await vi.advanceTimersByTimeAsync(100);
            expect(api.reportArtifactRender).not.toHaveBeenCalled();
            byTestId("artifactDocument")?.querySelector<HTMLButtonElement>("button")?.click();
            await vi.advanceTimersByTimeAsync(100);
            expect(byTestId("artifactDocument")?.textContent).toContain("Example");
            expect(api.reportArtifactRender).not.toHaveBeenCalled();
        });
    });

    it("reads a document again when its text could not be read and Try again is tapped", async () => {
        api.fetchArtifact.mockResolvedValue(opened(1, 1, "markdown"));
        api.fetchArtifactCode.mockRejectedValueOnce(new Error("offline"));
        api.fetchArtifactCode.mockResolvedValueOnce({ version: opened(1, 1).version, content: "# Notes" });
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        mountWindow(1, "markdown");
        await vi.waitFor(() =>
            expect(document.querySelector('[data-testid="artifactDocument"] button')).not.toBeNull()
        );

        document.querySelector<HTMLButtonElement>('[data-testid="artifactDocument"] button')?.click();
        await vi.waitFor(() => expect(byTestId("artifactDocument")?.textContent).toContain("Notes"));
        expect(api.fetchArtifactCode).toHaveBeenCalledTimes(2);
        warn.mockRestore();
    });

    it("reads the code of the version on show when Code is on", async () => {
        api.fetchArtifact.mockResolvedValue(opened(2, 2));
        api.fetchArtifactCode.mockResolvedValue({ version: opened(2, 2).version, content: "<h1>Hi</h1>\n<p>x</p>" });
        mountWindow(2);
        await vi.waitFor(() => expect(byTestId("artifactCode")).not.toBeNull());

        byTestId("artifactCode")?.click();
        await vi.waitFor(() => expect(byTestId("artifactCodeView")?.textContent).toContain("<h1>Hi</h1>"));
        expect(byTestId("codeView")?.querySelector(".code-meta")?.textContent).toContain("HTML");
        expect(byTestId("codeView")?.querySelectorAll(".code-line")).toHaveLength(2);
        expect(api.fetchArtifactCode).toHaveBeenCalledTimes(1);
        expect(byTestId("artifactFrame")).toBeNull();
    });

    it("lists the versions when asked and opens the one picked", async () => {
        api.fetchArtifact.mockImplementation((_id: string, _chat: unknown, version?: number) =>
            Promise.resolve(opened(version ?? 2, 2))
        );
        api.fetchArtifactVersions.mockResolvedValue([opened(2, 2).version, opened(1, 2).version]);
        mountWindow(2);
        await vi.waitFor(() => expect(byTestId("artifactVersions")).not.toBeNull());

        byTestId("artifactVersions")?.click();
        await vi.waitFor(() => expect(byTestId("artifactVersionMenu")?.querySelectorAll(".menu-row")).toHaveLength(2));
        byTestId("artifactVersionMenu")?.querySelectorAll<HTMLButtonElement>(".menu-row")[1].click();

        await vi.waitFor(() => expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v1.html"));
        // The owner's list stays open: Restore sits on the row that is picked
        expect(byTestId("artifactVersionMenu")).not.toBeNull();
        expect(byTestId("artifactRestoreRow")).not.toBeNull();
    });

    it("puts the list away when someone who is not the owner picks a version", async () => {
        api.fetchArtifact.mockImplementation((_id: string, _chat: unknown, version?: number) =>
            Promise.resolve(opened(version ?? 2, 2, "app", false))
        );
        api.fetchArtifactVersions.mockResolvedValue([opened(2, 2).version, opened(1, 2).version]);
        mountWindow(2);
        await vi.waitFor(() => expect(byTestId("artifactVersions")).not.toBeNull());
        byTestId("artifactVersions")?.click();
        await vi.waitFor(() => expect(byTestId("artifactVersionMenu")?.querySelectorAll(".menu-row")).toHaveLength(2));
        byTestId("artifactVersionMenu")?.querySelectorAll<HTMLButtonElement>(".menu-row")[1].click();
        await vi.waitFor(() => expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v1.html"));
        expect(byTestId("artifactVersionMenu")).toBeNull();
        expect(byTestId("artifactRestoreRow")).toBeNull();
    });

    it("drops the list down above the chat, asks the window for room once when it has none, and closes on a tap elsewhere", async () => {
        api.fetchArtifact.mockResolvedValue(opened(2, 2));
        api.fetchArtifactVersions.mockResolvedValue([opened(2, 2).version, opened(1, 2).version]);
        const screen = get(windowSize).height;
        const box = (top: number) =>
            ({ top, bottom: screen, left: 0, right: 428, width: 428, height: screen - top, x: 0, y: top } as DOMRect);
        // The window shows only its row above the chat: the list would start where the chat begins.
        chatOwnSheetHeightStore.set(screen - 300);
        const rect = vi
            .spyOn(HTMLElement.prototype, "getBoundingClientRect")
            .mockImplementation(function (this: HTMLElement) {
                return box(this.classList.contains("menu") ? 300 : 180);
            });
        const asked = get(openHereRoomRequestStore);
        mountWindow(2);
        await vi.waitFor(() => expect(byTestId("artifactVersions")).not.toBeNull());

        byTestId("artifactVersions")?.click();
        await vi.waitFor(() => expect(byTestId("artifactVersionMenu")?.querySelectorAll(".menu-row")).toHaveLength(2));
        expect(byTestId("artifactVersionMenu")?.classList.contains("in-sheet")).toBe(false);
        expect(byTestId("artifactVersionMenu")?.style.maxHeight).toBe("0px");
        expect(get(openHereRoomRequestStore)).toBe(asked + 1);

        // The window rose to the top behind the chat: the list ends above the chat's top, and nothing more is asked.
        rect.mockImplementation(function (this: HTMLElement) {
            return box(this.classList.contains("menu") ? 60 : 0);
        });
        chatOwnSheetHeightStore.set(screen - 400);
        await tick();
        expect(byTestId("artifactVersionMenu")?.style.maxHeight).toBe(`${400 - 60 - 12}px`);
        expect(get(openHereRoomRequestStore)).toBe(asked + 1);

        // A tap inside the list keeps it; a tap anywhere else puts it away.
        byTestId("artifactVersionMenu")?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        await tick();
        expect(byTestId("artifactVersionMenu")).not.toBeNull();
        document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        await tick();
        expect(byTestId("artifactVersionMenu")).toBeNull();

        rect.mockRestore();
        chatOwnSheetHeightStore.set(0);
    });

    it("counts a version made while the window stayed open as the latest once the list shows it", async () => {
        api.fetchArtifact.mockImplementation((_id: string, _chat: unknown, version?: number) =>
            Promise.resolve(opened(version ?? 2, 2))
        );
        api.fetchArtifactVersions.mockResolvedValue([opened(3, 3).version, opened(2, 3).version, opened(1, 3).version]);
        mountWindow(2);
        await vi.waitFor(() => expect(byTestId("artifactVersions")).not.toBeNull());
        expect(byTestId("artifactOldNote")).toBeNull();

        byTestId("artifactVersions")?.click();
        await vi.waitFor(() => expect(byTestId("artifactVersionMenu")?.querySelectorAll(".menu-row")).toHaveLength(3));
        await vi.waitFor(() => expect(byTestId("artifactOldNote")).not.toBeNull());

        byTestId("artifactOldNote")?.querySelector<HTMLButtonElement>("button")?.click();
        await vi.waitFor(() => expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v3.html"));
    });

    it("lets the owner restore an older version, which then opens as the new latest", async () => {
        api.fetchArtifact.mockImplementation((_id: string, _chat: unknown, version?: number) =>
            Promise.resolve(opened(version ?? 3, version === 4 ? 4 : 3))
        );
        let restored: (answer: ReturnType<typeof opened>) => void = () => {};
        api.restoreArtifactVersion.mockReturnValue(
            new Promise((resolve) => {
                restored = resolve;
            })
        );
        api.fetchArtifactVersions.mockResolvedValue([opened(3, 3).version, opened(1, 3).version]);
        mountWindow(1);
        await vi.waitFor(() => expect(byTestId("artifactRestore")).not.toBeNull());

        // Restore asks first, with the version's own title; nothing is restored until the owner says yes
        byTestId("artifactRestore")?.click();
        await vi.waitFor(() => expect(byTestId("artifactRestoreConfirm")).not.toBeNull());
        expect(api.restoreArtifactVersion).not.toHaveBeenCalled();
        // The list opened while the restore is on its way is put away once it is done.
        byTestId("artifactRestoreYes")?.click();
        byTestId("artifactVersions")?.click();
        await vi.waitFor(() => expect(byTestId("artifactVersionMenu")?.querySelectorAll(".menu-row")).toHaveLength(2));
        restored(opened(4, 4));
        await vi.waitFor(() => expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v4.html"));
        expect(api.restoreArtifactVersion).toHaveBeenCalledWith(ID, 1, { kind: "nearby", ref: "bubble" });
        expect(byTestId("artifactOldNote")).toBeNull();
        expect(byTestId("artifactVersionMenu")).toBeNull();
        expect(byTestId("artifactRestoreConfirm")).toBeNull();
    });

    it("stays on the version the person went on to while a restore was on its way", async () => {
        api.fetchArtifact.mockImplementation((_id: string, _chat: unknown, version?: number) =>
            Promise.resolve(opened(version ?? 3, 3))
        );
        let restored: (answer: ReturnType<typeof opened>) => void = () => {};
        api.restoreArtifactVersion.mockReturnValue(
            new Promise((resolve) => {
                restored = resolve;
            })
        );
        const website = mountWindow(1);
        await vi.waitFor(() => expect(byTestId("artifactRestore")).not.toBeNull());

        byTestId("artifactRestore")?.click();
        await vi.waitFor(() => expect(byTestId("artifactRestoreYes")).not.toBeNull());
        byTestId("artifactRestoreYes")?.click();
        website.version.set(2);
        await vi.waitFor(() => expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v2.html"));
        restored(opened(4, 4));
        await tick();
        await tick();
        expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v2.html");
        expect(api.fetchArtifact).not.toHaveBeenCalledWith(ID, expect.anything(), 4);
    });

    it("offers no restore to someone who is not the owner, and says so when a restore fails", async () => {
        api.fetchArtifact.mockResolvedValue(opened(1, 3, "app", false));
        mountWindow(1);
        await vi.waitFor(() => expect(byTestId("artifactOldNote")).not.toBeNull());
        expect(byTestId("artifactRestore")).toBeNull();
        component?.$destroy();

        api.fetchArtifact.mockResolvedValue(opened(1, 3));
        api.restoreArtifactVersion.mockRejectedValue(new api.ArtifactRequestError(409, "stale_version"));
        mountWindow(1);
        await vi.waitFor(() => expect(byTestId("artifactRestore")).not.toBeNull());
        byTestId("artifactRestore")?.click();
        await vi.waitFor(() => expect(byTestId("artifactRestoreYes")).not.toBeNull());
        byTestId("artifactRestoreYes")?.click();
        // The failure is said in the question that was asked, which stays open to try again
        await vi.waitFor(() => expect(byTestId("artifactRestoreFailed")).not.toBeNull());
        expect(byTestId("artifactRestoreConfirm")).not.toBeNull();
        expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v1.html");

        // Going back to the latest leaves the failure behind with the version it was about.
        api.fetchArtifact.mockResolvedValue(opened(3, 3));
        byTestId("artifactOldNote")?.querySelector<HTMLButtonElement>("button")?.click();
        await vi.waitFor(() => expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v3.html"));
        expect(byTestId("artifactRestoreFailed")).toBeNull();
        expect(byTestId("artifactRestoreConfirm")).toBeNull();
    });

    it("lets only the owner share: the link is turned on at once, saved, and copied", async () => {
        api.fetchArtifact.mockResolvedValue(opened(3));
        api.fetchArtifactVersions.mockResolvedValue([]);
        let saved: (artifact: unknown) => void = () => {};
        api.shareArtifact.mockReturnValue(
            new Promise((resolve) => {
                saved = resolve;
            })
        );
        const writeText = vi.fn(() => Promise.resolve());
        Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
        mountWindow(3);
        await vi.waitFor(() => expect(byTestId("artifactShare")).not.toBeNull());

        // One list at a time: Share puts the Versions list away
        byTestId("artifactVersions")?.click();
        await vi.waitFor(() => expect(byTestId("artifactVersionMenu")).not.toBeNull());
        byTestId("artifactShare")?.click();
        await vi.waitFor(() => expect(byTestId("artifactShareMenu")).not.toBeNull());
        expect(byTestId("artifactVersionMenu")).toBeNull();
        expect(byTestId("artifactCopyLink")).toBeNull();
        await openWho();
        expect(byTestId("artifactOpenChat")?.getAttribute("aria-checked")).toBe("true");
        expect(byTestId("artifactOpenLink")?.textContent).toContain("Publishes it and copies the link");

        // One tap: it shares by link, publishes the page on show and copies the link
        api.publishArtifact.mockResolvedValue({
            ...opened(3).artifact,
            openScope: "link",
            published: { version: 3, at: "2026-11-20T09:12:00Z" },
        });
        await pick("artifactOpenLink");
        expect(api.shareArtifact).toHaveBeenCalledWith(ID, { openScope: "link" }, { kind: "nearby", ref: "bubble" });
        // Nothing is said from what was only asked for, and nothing else is sent until it is saved
        expect(access()).toBe("chat");
        expect((byTestId("artifactPublish") as HTMLButtonElement).disabled).toBe(true);
        expect(byTestId("artifactCopyLink")).toBeNull();
        await openWho();
        expect(byTestId("artifactOpenLink")?.getAttribute("aria-checked")).toBe("false");
        byTestId("artifactOpenChat")?.click();
        expect(api.shareArtifact).toHaveBeenCalledTimes(1);
        expect(api.publishArtifact).not.toHaveBeenCalled();
        byTestId("sharePanel")?.querySelector<HTMLButtonElement>("[data-back]")?.click();
        await tick();

        saved({ ...opened(3).artifact, openScope: "link", followsLatest: false, published: null });
        await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(`https://orbit.test/a/${ID}`));
        expect(api.publishArtifact).toHaveBeenCalledWith(ID, 3, { kind: "nearby", ref: "bubble" });
        // The panel stays, and says it itself
        await vi.waitFor(() => expect(linkState()).toBe("published"));
        await vi.waitFor(() => expect(byTestId("artifactLinkCopied")).not.toBeNull());
        expect(byTestId("artifactReceipt")).toBeNull();

        // Picking what is already saved sends nothing
        await openWho();
        expect(byTestId("artifactOpenLink")?.textContent).toContain("No sign-in needed");
        await pick("artifactOpenLink");
        expect(api.shareArtifact).toHaveBeenCalledTimes(1);
        expect(api.publishArtifact).toHaveBeenCalledTimes(1);

        document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        await vi.waitFor(() => expect(byTestId("artifactShareMenu")).toBeNull());
    });

    it("goes back to what was saved when sharing fails, and shows the link when it cannot be copied", async () => {
        api.fetchArtifact.mockResolvedValue({
            ...opened(3),
            artifact: {
                ...opened(3).artifact,
                openScope: "link",
                published: { version: 3, at: "2026-11-20T09:12:00Z", available: true },
            },
        });
        api.shareArtifact.mockRejectedValue(new api.ArtifactRequestError(0, "offline"));
        Object.defineProperty(navigator, "clipboard", {
            value: { writeText: () => Promise.reject(new Error("denied")) },
            configurable: true,
        });
        mountWindow(3);
        await vi.waitFor(() => expect(byTestId("artifactShare")).not.toBeNull());
        byTestId("artifactShare")?.click();
        await vi.waitFor(() => expect(byTestId("artifactCopyLink")).not.toBeNull());

        byTestId("artifactCopyLink")?.click();
        await vi.waitFor(() => expect(byTestId("artifactLinkText")?.textContent).toBe(`https://orbit.test/a/${ID}`));

        // Stopping the link is asked first; taking it back fails here too
        api.unpublishArtifact.mockRejectedValue(new api.ArtifactRequestError(0, "offline"));
        await stopSharing();
        await vi.waitFor(() => expect(byTestId("shareFailed")).not.toBeNull());
        // What did not happen is not claimed: the link is still there, and nothing was changed after the failure
        expect(access()).toBe("link");
        expect(linkState()).toBe("published");
        expect(api.shareArtifact).not.toHaveBeenCalled();
        await openWho();
        expect(byTestId("artifactOpenLink")?.getAttribute("aria-checked")).toBe("true");
        expect(byTestId("artifactOpenChat")?.getAttribute("aria-checked")).toBe("false");
    });

    describe("Publish (round 2): the page people open by its link only changes when its owner publishes", () => {
        const CHAT = { kind: "nearby", ref: "bubble" };
        const AT = "2026-11-20T09:12:00Z";

        /** An artifact shared the way the test says, with what was published (nothing by default). */
        function sharedAs(
            openScope: string,
            latest: number,
            published?: { version: number; at?: string; available?: boolean },
            owner = true,
            followsLatest = false
        ) {
            const base = opened(latest, latest, "app", owner);
            return {
                ...base,
                artifact: {
                    ...base.artifact,
                    openScope,
                    followsLatest,
                    updatedAt: "2026-11-20T09:40:00Z",
                    published: published ? { at: AT, ...published } : null,
                },
            };
        }
        const change = (number: number, summary: string, askedByName: string | null = "Sara") => ({
            ...opened(number, 5).version,
            summary,
            askedByName,
        });
        /** Opens the page as `answer` says, and waits for its frame. */
        async function mountAs(answer: ReturnType<typeof sharedAs>, version = answer.version.number) {
            api.fetchArtifact.mockImplementation((_id: string, _chat: unknown, wanted?: number) =>
                Promise.resolve({
                    ...answer,
                    version: {
                        ...answer.version,
                        number: wanted ?? answer.version.number,
                        url: `https://artifacts.test/v${wanted ?? answer.version.number}.html`,
                    },
                })
            );
            const website = mountWindow(version);
            await vi.waitFor(() => expect(byTestId("artifactFrame")).not.toBeNull());
            return website;
        }
        const published4 = () => ({
            ...sharedAs("link", 4).artifact,
            published: { version: 4, at: "2026-11-20T10:00:00Z" },
        });
        async function openSheet() {
            await vi.waitFor(() => expect(byTestId("artifactPublishBar")).not.toBeNull());
            byTestId("artifactPublishBar")?.click();
            await vi.waitFor(() => expect(byTestId("artifactPublishSheet")).not.toBeNull());
        }

        it("tells a first share it is not published yet, and Publish and copy link publishes the page on show and copies its link", async () => {
            const writeText = vi.fn(() => Promise.resolve());
            Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
            await mountAs(sharedAs("link", 3));
            // The bar says so with Publish beside it, and Share explains it
            expect(byTestId("artifactNotPublished")).not.toBeNull();
            await openShareMenu();
            // Nothing opens by the link yet, so the panel does not say it does
            expect(access()).toBe("chat");
            expect(byTestId("artifactCopyLink")).toBeNull();
            api.publishArtifact.mockResolvedValue({
                ...sharedAs("link", 3).artifact,
                published: { version: 3, at: AT },
            });
            byTestId("artifactPublish")?.click();
            await tick();
            expect(api.publishArtifact).toHaveBeenCalledWith(ID, 3, CHAT);
            await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(`https://orbit.test/a/${ID}`));
            // The panel stays and says it is published, with Copy link in it: no bar over it
            await vi.waitFor(() => expect(linkState()).toBe("published"));
            await vi.waitFor(() => expect(byTestId("artifactLinkCopied")).not.toBeNull());
            expect(byTestId("artifactReceipt")).toBeNull();
            expect(byTestId("artifactNotPublished")).toBeNull();
        });

        it("puts who can open it back when the publish behind that one tap fails, and never says it is open by link", async () => {
            vi.spyOn(console, "warn").mockImplementation(() => undefined);
            // The server holds what was last saved, and says so whenever the page is opened again
            let held = "me";
            api.shareArtifact.mockImplementation((_id: string, sharing: { openScope: string }) => {
                held = sharing.openScope;
                return Promise.resolve({ ...sharedAs(held, 3).artifact, published: null });
            });
            api.publishArtifact.mockRejectedValue(new api.ArtifactRequestError(0, "offline"));
            await mountAs(sharedAs("me", 3));
            api.fetchArtifact.mockImplementation(() => Promise.resolve(sharedAs(held, 3)));
            await openShareMenu();
            await pick("artifactOpenLink");
            await vi.waitFor(() => expect(api.shareArtifact).toHaveBeenCalledTimes(2));
            // Kept to its owner again, not left open to its chat by a choice that only meant the link
            expect(api.shareArtifact).toHaveBeenLastCalledWith(ID, { openScope: "me" }, CHAT);
            await vi.waitFor(() => expect(byTestId("shareFailed")).not.toBeNull());
            await vi.waitFor(() => expect(access()).toBe("off"));
            // No link ever opened anything, so nothing is said about links already sent
            expect(document.querySelector(".old-links")).toBeNull();
            await openWho();
            expect(byTestId("artifactOpenMe")?.getAttribute("aria-checked")).toBe("true");
            expect(byTestId("artifactOpenLink")?.getAttribute("aria-checked")).toBe("false");
        });

        it("has the floating chat button wait while its Share is on screen, and lets it back when Share or the window goes", async () => {
            await mountAs(sharedAs("me", 3));
            expect(get(openHereShareOpenStore)).toBe(0);
            await openShareMenu();
            expect(get(openHereShareOpenStore)).toBe(1);
            byTestId("artifactShare")?.click();
            await tick();
            expect(get(openHereShareOpenStore)).toBe(0);
            await openShareMenu();
            expect(get(openHereShareOpenStore)).toBe(1);
            component?.$destroy();
            component = undefined;
            expect(get(openHereShareOpenStore)).toBe(0);
        });

        it("keeps who can open it as it was while a publish is on its way, and never writes it over with the answer", async () => {
            await mountAs(sharedAs("link", 3));
            await openShareMenu();
            let done: (artifact: unknown) => void = () => {};
            api.publishArtifact.mockReturnValue(
                new Promise((resolve) => {
                    done = resolve;
                })
            );
            byTestId("artifactPublish")?.click();
            await tick();
            // The choices wait, so nothing can be saved that the answer would then undo
            await openWho();
            expect((byTestId("artifactOpenLink") as HTMLButtonElement).disabled).toBe(true);
            byTestId("artifactOpenLink")?.click();
            expect(api.shareArtifact).not.toHaveBeenCalled();

            // The answer says what was published and nothing about sharing
            done({ ...sharedAs("link", 3).artifact, openScope: "chat", published: { version: 3, at: AT } });
            await vi.waitFor(() => expect((byTestId("artifactOpenLink") as HTMLButtonElement).disabled).toBe(false));
            expect(byTestId("artifactOpenLink")?.getAttribute("aria-checked")).toBe("true");
            byTestId("sharePanel")?.querySelector<HTMLButtonElement>("[data-back]")?.click();
            await vi.waitFor(() => expect(linkState()).toBe("published"));
        });

        it("keeps what was published when the page was being opened again from before it, as it moves out of Just you", async () => {
            api.fetchArtifact.mockResolvedValueOnce(sharedAs("me", 3));
            api.shareArtifact.mockResolvedValue({ ...sharedAs("link", 3).artifact });
            mountWindow(3);
            await openShareMenu();
            // Anyone with the link from Just you opens the version on show again; that answer is slow and was made before the publish
            let slowOpening: (answer: unknown) => void = () => {};
            api.fetchArtifact.mockReturnValueOnce(
                new Promise((resolve) => {
                    slowOpening = resolve;
                })
            );
            api.publishArtifact.mockResolvedValue({
                ...sharedAs("link", 3).artifact,
                published: { version: 3, at: AT },
            });
            await pick("artifactOpenLink");
            await vi.waitFor(() => expect(api.fetchArtifact).toHaveBeenCalledTimes(2));
            await vi.waitFor(() => expect((byTestId("artifactPublish") as HTMLButtonElement).disabled).toBe(false));
            byTestId("artifactPublish")?.click();
            await vi.waitFor(() => expect(linkState()).toBe("published"));

            slowOpening(sharedAs("link", 3));
            await tick();
            await tick();
            // Still published: the late answer did not put it back to not published
            expect(linkState()).toBe("published");
            expect(byTestId("artifactNotPublished")).toBeNull();
        });

        it("offers Publish only for the latest: a newer version is opened first, and then it is the one that goes out", async () => {
            api.fetchArtifact.mockImplementation((_id: string, _chat: unknown, version?: number) =>
                Promise.resolve(
                    version === 4 ? sharedAs("link", 4, { version: 3 }) : sharedAs("link", 3, { version: 3 })
                )
            );
            api.fetchArtifactVersions.mockResolvedValue([opened(4, 4).version, opened(3, 4).version]);
            api.publishArtifact.mockResolvedValue(published4());
            mountWindow(3);
            // Version 4 shows in the list while version 3 is still the one on show
            await vi.waitFor(() => expect(byTestId("artifactVersions")).not.toBeNull());
            byTestId("artifactVersions")?.click();
            await vi.waitFor(() => expect(byTestId("artifactOldNote")).not.toBeNull());
            // Nothing to publish from a version the owner has not opened
            expect(byTestId("artifactPublishBar")).toBeNull();

            await openShareMenu();
            expect(byTestId("artifactDraftPublish")).toBeNull();
            expect(byTestId("artifactDraftBackToLatest")).not.toBeNull();
            expect(api.publishArtifact).not.toHaveBeenCalled();

            // Back on the latest: the bar is there, and its sheet publishes that exact version
            byTestId("artifactShare")?.click();
            await tick();
            byTestId("artifactOldNote")?.querySelector<HTMLButtonElement>("button")?.click();
            await vi.waitFor(() => expect(api.fetchArtifact).toHaveBeenLastCalledWith(ID, CHAT, 4, "window"));
            await openSheet();
            byTestId("artifactPublishChanges")?.click();
            await tick();
            expect(api.publishArtifact).toHaveBeenCalledWith(ID, 4, CHAT);
            await vi.waitFor(() => expect(byTestId("artifactReceipt")).not.toBeNull());
            expect(byTestId("artifactUnpublished")).toBeNull();
        });

        it("takes the answer's word on what was published when only a sharing choice came back meanwhile", async () => {
            const published = { version: 3, available: true };
            api.fetchArtifact.mockResolvedValueOnce(sharedAs("me", 3, published));
            api.shareArtifact.mockResolvedValueOnce(sharedAs("link", 3, published).artifact);
            api.publishArtifact.mockReturnValue(
                new Promise(() => {
                    // Never answers
                })
            );
            mountWindow(3);
            await openShareMenu();
            // Anyone with the link from Just you opens the page again; that answer is slow, and says the published version is gone
            let slowOpening: (answer: unknown) => void = () => {};
            api.fetchArtifact.mockReturnValueOnce(
                new Promise((resolve) => {
                    slowOpening = resolve;
                })
            );
            await pick("artifactOpenLink");
            await vi.waitFor(() => expect(api.fetchArtifact).toHaveBeenCalledTimes(2));
            // The sharing choice comes back before it does
            await vi.waitFor(() => expect(access()).toBe("link"));

            slowOpening(sharedAs("link", 3, { version: 3, available: false }));
            // A published version that is gone is not published: nothing says the link opens it
            await vi.waitFor(() => expect(access()).toBe("chat"));
        });

        it("says an older page shows every change right away, and Only publish when I choose publishes what is on show", async () => {
            api.publishArtifact.mockResolvedValue({
                ...sharedAs("link", 3).artifact,
                published: { version: 3, at: AT },
            });
            await mountAs(sharedAs("link", 3, undefined, true, true));
            // Nothing to publish yet, and the link is there to copy
            expect(byTestId("artifactNotPublished")).toBeNull();
            await openShareMenu();
            expect(linkState()).toBe("live");
            expect(byTestId("shareStrip")).not.toBeNull();
            expect(byTestId("artifactCopyLink")).not.toBeNull();
            byTestId("artifactDraftPublish")?.click();
            await tick();
            expect(api.publishArtifact).toHaveBeenCalledWith(ID, 3, CHAT);
            await vi.waitFor(() => expect(linkState()).toBe("published"));
            expect(byTestId("shareStrip")).toBeNull();
        });

        it("shows the newer changes on top of Share, and its Publish sends them without leaving the panel", async () => {
            await mountAs(sharedAs("link", 5, { version: 3 }));
            await openShareMenu();
            expect(linkState()).toBe("published");
            expect(byTestId("artifactCopyLink")).not.toBeNull();
            expect(byTestId("shareStrip")).not.toBeNull();
            api.publishArtifact.mockResolvedValue({
                ...sharedAs("link", 5).artifact,
                published: { version: 5, at: AT },
            });
            byTestId("artifactDraftPublish")?.click();
            await vi.waitFor(() => expect(byTestId("shareStrip")).toBeNull());
            expect(api.publishArtifact).toHaveBeenCalledWith(ID, 5, CHAT);
            expect(byTestId("artifactShareMenu")).not.toBeNull();
            expect(byTestId("artifactPublishSheet")).toBeNull();
        });

        describe("an item set to Public before there was only the link", () => {
            it("reads as Anyone with the link, showing what was published", async () => {
                await mountAs(sharedAs("public", 3, { version: 3 }));
                await openShareMenu();
                expect(access()).toBe("link");
                expect(byTestId("artifactPublish")).toBeNull();
                expect(byTestId("artifactCopyLink")).not.toBeNull();
                await openWho();
                expect(byTestId("artifactOpenPublic")).toBeNull();
                expect(byTestId("artifactOpenLink")?.getAttribute("aria-checked")).toBe("true");
                expect(byTestId("artifactOpenChat")?.getAttribute("aria-checked")).toBe("false");
            });

            it("opens nothing yet when nothing was published, gives no link, and publishes on one tap without changing the choice", async () => {
                api.publishArtifact.mockResolvedValue({
                    ...sharedAs("public", 3).artifact,
                    published: { version: 3, at: AT },
                });
                await mountAs(sharedAs("public", 3));
                await openShareMenu();
                expect(byTestId("artifactCopyLink")).toBeNull();
                await openWho();
                expect(byTestId("artifactOpenLink")?.getAttribute("aria-checked")).toBe("false");

                // One tap publishes it, and never turns it into a plain link first
                await pick("artifactOpenLink");
                expect(api.shareArtifact).not.toHaveBeenCalled();
                expect(api.publishArtifact).toHaveBeenCalledWith(ID, 3, CHAT);
                await vi.waitFor(() => expect(byTestId("artifactCopyLink")).not.toBeNull());
            });
        });

        it("tells the owner in the window when the latest is newer than the published one, and Publish opens what is going out", async () => {
            api.fetchArtifactVersions.mockResolvedValue([
                change(4, "Moved demos to 6 PM"),
                change(3, "Added the attendee list"),
            ]);
            api.publishArtifact.mockResolvedValue(published4());
            await mountAs(sharedAs("link", 4, { version: 2 }));
            await vi.waitFor(() => expect(byTestId("artifactUnpublished")).not.toBeNull());

            byTestId("artifactPublishBar")?.click();
            await vi.waitFor(() => expect(byTestId("artifactPublishSheet")).not.toBeNull());
            // Nothing was published by the tap: the sheet lists each change since, and who asked
            expect(api.publishArtifact).not.toHaveBeenCalled();
            await vi.waitFor(() =>
                expect(document.querySelectorAll('[data-testid="artifactChangeRow"]')).toHaveLength(2)
            );
            expect(byTestId("artifactUnpublished")).toBeNull();

            byTestId("artifactPublishChanges")?.click();
            await tick();
            expect(api.publishArtifact).toHaveBeenCalledWith(ID, 4, CHAT);
            expect((byTestId("artifactPublishChanges") as HTMLButtonElement | null)?.disabled ?? true).toBe(true);
            await vi.waitFor(() => expect(byTestId("artifactPublishSheet")).toBeNull());
            await vi.waitFor(() => expect(byTestId("artifactReceipt")).not.toBeNull());
            expect(byTestId("artifactUnpublished")).toBeNull();
        });

        it("keeps the sheet and says so when publishing fails, and tries again on the next tap", async () => {
            api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
            api.publishArtifact.mockRejectedValueOnce(new api.ArtifactRequestError(0, "offline"));
            await mountAs(sharedAs("link", 4, { version: 3 }));
            await openSheet();
            byTestId("artifactPublishChanges")?.click();
            await vi.waitFor(() => expect(byTestId("artifactPublishFailedMenu")).not.toBeNull());
            expect(byTestId("artifactPublishSheet")).not.toBeNull();

            api.publishArtifact.mockResolvedValue(published4());
            byTestId("artifactPublishChanges")?.click();
            await vi.waitFor(() => expect(byTestId("artifactReceipt")).not.toBeNull());
            expect(byTestId("artifactPublishFailedMenu")).toBeNull();
        });

        it("previews what visitors see against the owner's changes, then goes back to the sheet or publishes from there", async () => {
            api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
            api.publishArtifact.mockResolvedValue(published4());
            await mountAs(sharedAs("link", 4, { version: 3 }));
            await openSheet();

            byTestId("artifactPreview")?.click();
            await vi.waitFor(() => expect(byTestId("artifactPreviewBar")).not.toBeNull());
            // The published version is what shows first, and the window's own buttons are put away
            await vi.waitFor(() => expect(api.fetchArtifact).toHaveBeenLastCalledWith(ID, CHAT, 3, "lookup"));
            expect(byTestId("artifactShare")).toBeNull();
            expect(byTestId("artifactPreviewFooter")).not.toBeNull();
            expect(byTestId("artifactOldNote")).toBeNull();

            byTestId("artifactPreviewChanges")?.click();
            await vi.waitFor(() => expect(api.fetchArtifact).toHaveBeenLastCalledWith(ID, CHAT, 4, "lookup"));

            // Back returns to the sheet on the latest
            byTestId("artifactPreviewBack")?.click();
            await vi.waitFor(() => expect(byTestId("artifactPublishSheet")).not.toBeNull());
            expect(byTestId("artifactPreviewBar")).toBeNull();

            // And Publish changes from the preview sends the latest, whichever side was showing
            byTestId("artifactPreview")?.click();
            await vi.waitFor(() => expect(api.fetchArtifact).toHaveBeenLastCalledWith(ID, CHAT, 3, "lookup"));
            await vi.waitFor(() => expect(byTestId("artifactPreviewFooter")).not.toBeNull());
            // From now on the server says what it published, as it does
            const afterPublish = sharedAs("link", 4, { version: 4 });
            api.fetchArtifact.mockImplementation((_id: string, _chat: unknown, wanted?: number) =>
                Promise.resolve({
                    ...afterPublish,
                    version: {
                        ...afterPublish.version,
                        number: wanted ?? 4,
                        url: `https://artifacts.test/v${wanted ?? 4}.html`,
                    },
                })
            );
            byTestId("artifactPreviewPublish")?.click();
            await tick();
            expect(api.publishArtifact).toHaveBeenCalledWith(ID, 4, CHAT);
            await vi.waitFor(() => expect(byTestId("artifactReceipt")).not.toBeNull());
            expect(byTestId("artifactPreviewBar")).toBeNull();
        });

        it("publishes the version the owner reviewed, not a newer one that came in while the preview opened", async () => {
            api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
            api.publishArtifact.mockResolvedValue(published4());
            await mountAs(sharedAs("link", 4, { version: 3 }));
            await openSheet();

            // A newer version (5) is made meanwhile: opening the preview's page is what tells the window about it
            const newer = sharedAs("link", 5, { version: 3 });
            api.fetchArtifact.mockImplementation((_id: string, _chat: unknown, wanted?: number) =>
                Promise.resolve({
                    ...newer,
                    version: {
                        ...newer.version,
                        number: wanted ?? 5,
                        url: `https://artifacts.test/v${wanted ?? 5}.html`,
                    },
                })
            );
            byTestId("artifactPreview")?.click();
            await vi.waitFor(() => expect(api.fetchArtifact).toHaveBeenLastCalledWith(ID, CHAT, 3, "lookup"));
            await vi.waitFor(() => expect(byTestId("artifactPreviewFooter")).not.toBeNull());
            const afterPublish = sharedAs("link", 5, { version: 4 });
            api.fetchArtifact.mockImplementation((_id: string, _chat: unknown, wanted?: number) =>
                Promise.resolve({
                    ...afterPublish,
                    version: {
                        ...afterPublish.version,
                        number: wanted ?? 5,
                        url: `https://artifacts.test/v${wanted ?? 5}.html`,
                    },
                })
            );
            byTestId("artifactPreviewPublish")?.click();
            await tick();
            // 4 is what the sheet listed, 5 was never looked at
            expect(api.publishArtifact).toHaveBeenCalledTimes(1);
            expect(api.publishArtifact).toHaveBeenCalledWith(ID, 4, CHAT);
            // The page that comes on show is 5, which is not out: its bar says it has changes, and no receipt claims it is live
            await vi.waitFor(() => expect(byTestId("artifactPreviewBar")).toBeNull());
            await vi.waitFor(() => expect(byTestId("artifactPublishBar")).not.toBeNull());
            expect(byTestId("artifactReceipt")).toBeNull();
        });

        it('keeps an older page out of "Every change goes live" when an opening that began before Unpublish answers after it', async () => {
            api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
            const live = sharedAs("link", 4, undefined, true, true);
            const website = await mountAs(live);
            // The question about stopping is open, and an earlier version is asked for (it is on its way) while the page
            // still shows every change. Taking the link back will work, and keeping it for the chat will not
            api.unpublishArtifact.mockResolvedValue({ ...live.artifact, published: null, followsLatest: false });
            api.shareArtifact.mockRejectedValue(new api.ArtifactRequestError(0, "offline"));
            vi.spyOn(console, "warn").mockImplementation(() => undefined);
            await pick("artifactOpenChat");
            await vi.waitFor(() => expect(byTestId("shareStopYes")).not.toBeNull());
            let answer: (value: unknown) => void = () => undefined;
            api.fetchArtifact.mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        answer = resolve;
                    })
            );
            website.version.set(3);
            await tick();
            // Asked again after the failure, the server says what it holds now
            api.fetchArtifact.mockResolvedValue({
                ...live,
                artifact: { ...live.artifact, published: null, followsLatest: false },
                version: { ...live.version, number: 3, url: "https://artifacts.test/v3.html" },
            });
            byTestId("shareStopYes")?.click();
            await vi.waitFor(() => expect(byTestId("shareFailed")).not.toBeNull());
            // The answer was made before Unpublish: it must not bring "Every change goes live" back
            answer({ ...live, version: { ...live.version, number: 3, url: "https://artifacts.test/v3.html" } });
            await vi.waitFor(() =>
                expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v3.html")
            );
            // The panel is still open, and says nothing opens by the link
            await tick();
            expect(byTestId("artifactShareMenu")).not.toBeNull();
            expect(access()).toBe("chat");
        });

        // A guard, not the regression test for the followsLatest fix: `followsLatest` shows nowhere in the window once the page is switched
        // away from the link, so this passes with or without that part of the fix. It pins the scope and the absence of the link box.
        it("keeps the owner's change of who can open it when an answer made before it comes back (guard)", async () => {
            api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
            const live = sharedAs("link", 4, undefined, true, true);
            const website = await mountAs(live);
            await openShareMenu();
            expect(linkState()).toBe("live");
            // An earlier version is asked for (it is on its way) while the page is still open to the link
            let answer: (value: unknown) => void = () => undefined;
            api.fetchArtifact.mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        answer = resolve;
                    })
            );
            website.version.set(3);
            await tick();
            // The owner switches it to Just you, and that is saved
            api.unpublishArtifact.mockResolvedValue({ ...live.artifact, published: null, followsLatest: false });
            api.shareArtifact.mockResolvedValue({ ...live.artifact, openScope: "me", followsLatest: false });
            await stopSharing("artifactOpenMe");
            await vi.waitFor(() => expect(api.shareArtifact).toHaveBeenCalled());
            await tick();
            // The answer was made before: it must not bring the link back, nor what the link did
            answer({ ...live, version: { ...live.version, number: 3, url: "https://artifacts.test/v3.html" } });
            await vi.waitFor(() =>
                expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v3.html")
            );
            await openWho();
            expect(byTestId("artifactOpenMe")?.getAttribute("aria-checked")).toBe("true");
            expect(byTestId("artifactOpenLink")?.getAttribute("aria-checked")).toBe("false");
        });

        it("shows the link to copy by hand when the clipboard says no, and takes it away with the receipt at Just you", async () => {
            Object.defineProperty(navigator, "clipboard", {
                value: { writeText: vi.fn(() => Promise.reject(new Error("denied"))) },
                configurable: true,
            });
            api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
            await mountAs(sharedAs("link", 4, { version: 3 }));
            await openSheet();
            api.publishArtifact.mockResolvedValue(published4());
            byTestId("artifactPublishChanges")?.click();
            await vi.waitFor(() => expect(byTestId("artifactReceipt")).not.toBeNull());
            byTestId("artifactReceiptCopy")?.click();
            await vi.waitFor(() =>
                expect(byTestId("artifactReceiptLinkText")?.textContent).toBe(`https://orbit.test/a/${ID}`)
            );

            // Copy link in the panel says it the same way
            await openShareMenu();
            byTestId("artifactCopyLink")?.click();
            await vi.waitFor(() =>
                expect(byTestId("artifactLinkText")?.textContent).toBe(`https://orbit.test/a/${ID}`)
            );

            api.unpublishArtifact.mockResolvedValue({ ...published4(), published: null });
            api.shareArtifact.mockResolvedValue({ ...published4(), openScope: "me", published: null });
            api.fetchArtifact.mockResolvedValue({
                ...sharedAs("me", 4),
                artifact: { ...published4(), openScope: "me", published: null },
            });
            await stopSharing("artifactOpenMe");
            await vi.waitFor(() => expect(access()).toBe("off"));
            expect(byTestId("artifactReceipt")).toBeNull();
            expect(byTestId("artifactLinkText")).toBeNull();
        });

        it("does not leave Published selected when the published version could not be opened for the preview", async () => {
            api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
            vi.spyOn(console, "warn").mockImplementation(() => undefined);
            await mountAs(sharedAs("link", 4, { version: 3 }));
            await openSheet();
            api.fetchArtifact.mockRejectedValue(new api.ArtifactRequestError(0, "offline"));
            byTestId("artifactPreview")?.click();
            await vi.waitFor(() => expect(byTestId("artifactSwitchFailed")).not.toBeNull());
            // Version 4 is still on show, and that is the side that is selected
            expect(byTestId("artifactPreviewChanges")?.getAttribute("aria-checked")).toBe("true");
            expect(byTestId("artifactPreviewPublished")?.getAttribute("aria-checked")).toBe("false");
        });

        it("opens the newest version first when one came in while the Publish changes sheet was open", async () => {
            api.fetchArtifactVersions.mockResolvedValue([change(5, "Added a map"), change(4, "Moved demos to 6 PM")]);
            await mountAs(sharedAs("link", 4, { version: 3 }));
            await openSheet();
            // Version 5 is listed now: nothing goes out unseen, so the sheet says to open it first
            expect(byTestId("artifactPublishChanges")).toBeNull();
            expect(api.publishArtifact).not.toHaveBeenCalled();
            byTestId("artifactPublishOpenLatestSheet")?.click();
            await vi.waitFor(() => expect(api.fetchArtifact).toHaveBeenLastCalledWith(ID, CHAT, 5, "window"));
        });

        it("does not send a newer version from the preview until it has been opened there", async () => {
            api.fetchArtifactVersions.mockResolvedValue([change(5, "Added a map"), change(4, "Moved demos to 6 PM")]);
            await mountAs(sharedAs("link", 4, { version: 3 }));
            await openSheet();
            // Version 5 was listed after the sheet opened: Preview is still offered, and opens the published page first
            byTestId("artifactPreview")?.click();
            await vi.waitFor(() => expect(api.fetchArtifact).toHaveBeenLastCalledWith(ID, CHAT, 3, "lookup"));
            await vi.waitFor(() => expect(byTestId("artifactPreviewFooter")).not.toBeNull());
            const publishButton = byTestId("artifactPreviewPublish") as HTMLButtonElement;
            expect(publishButton.disabled).toBe(true);
            publishButton.click();
            await tick();
            expect(api.publishArtifact).not.toHaveBeenCalled();

            // Opening Your changes opens 5, and only then can it go out
            api.publishArtifact.mockResolvedValue({
                ...sharedAs("link", 5).artifact,
                published: { version: 5, at: AT },
            });
            byTestId("artifactPreviewChanges")?.click();
            await vi.waitFor(() => expect(api.fetchArtifact).toHaveBeenLastCalledWith(ID, CHAT, 5, "lookup"));
            await vi.waitFor(() =>
                expect((byTestId("artifactPreviewPublish") as HTMLButtonElement).disabled).toBe(false)
            );
            // Back on the published side, the one that was opened can still go out
            byTestId("artifactPreviewPublished")?.click();
            await vi.waitFor(() => expect(api.fetchArtifact).toHaveBeenLastCalledWith(ID, CHAT, 3, "lookup"));
            expect((byTestId("artifactPreviewPublish") as HTMLButtonElement).disabled).toBe(false);
            byTestId("artifactPreviewPublish")?.click();
            await tick();
            expect(api.publishArtifact).toHaveBeenCalledTimes(1);
            expect(api.publishArtifact).toHaveBeenCalledWith(ID, 5, CHAT);
        });

        it("switches between Published and Your changes with the arrow keys, from one Tab stop", async () => {
            api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
            await mountAs(sharedAs("link", 4, { version: 3 }));
            await openSheet();
            byTestId("artifactPreview")?.click();
            await vi.waitFor(() => expect(api.fetchArtifact).toHaveBeenLastCalledWith(ID, CHAT, 3, "lookup"));
            // The bar is drawn again each time a page opens: the sides are looked for again every time
            const published = () => byTestId("artifactPreviewPublished") as HTMLButtonElement;
            const changes = () => byTestId("artifactPreviewChanges") as HTMLButtonElement;
            await vi.waitFor(() => expect(published()).not.toBeNull());
            // Only the side on show is a Tab stop
            expect(published().tabIndex).toBe(0);
            expect(changes().tabIndex).toBe(-1);
            published().focus();
            const press = (key: string) => {
                (document.activeElement as HTMLElement).dispatchEvent(
                    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
                );
            };
            press("ArrowRight");
            await vi.waitFor(() => expect(api.fetchArtifact).toHaveBeenLastCalledWith(ID, CHAT, 4, "lookup"));
            await vi.waitFor(() => expect(changes()?.getAttribute("aria-checked")).toBe("true"));
            expect(changes().tabIndex).toBe(0);
            expect(published().tabIndex).toBe(-1);
            await vi.waitFor(() => expect(document.activeElement).toBe(changes()));
            press("ArrowLeft");
            await vi.waitFor(() => expect(published()?.getAttribute("aria-checked")).toBe("true"));
            await vi.waitFor(() => expect(document.activeElement).toBe(published()));
            press("End");
            await vi.waitFor(() => expect(changes()?.getAttribute("aria-checked")).toBe("true"));
            press("Home");
            await vi.waitFor(() => expect(published()?.getAttribute("aria-checked")).toBe("true"));
        });

        it("says why Publish changes waits in the preview, and not when the version it sends has been opened", async () => {
            api.fetchArtifactVersions.mockResolvedValue([change(5, "Added a map"), change(4, "Moved demos to 6 PM")]);
            await mountAs(sharedAs("link", 4, { version: 3 }));
            await openSheet();
            byTestId("artifactPreview")?.click();
            await vi.waitFor(() => expect(byTestId("artifactPreviewFooter")).not.toBeNull());
            const hint = byTestId("artifactPreviewHint");
            expect(hint).not.toBeNull();
            // The disabled button is described by it, for a screen reader
            expect(byTestId("artifactPreviewPublish")?.getAttribute("aria-describedby")).toBe(hint?.id);
            byTestId("artifactPreviewChanges")?.click();
            await vi.waitFor(() => expect(byTestId("artifactPreviewHint")).toBeNull());
            expect(byTestId("artifactPreviewPublish")?.getAttribute("aria-describedby")).toBeNull();
        });

        it("keeps the keyboard focus on the side that is on show when the other could not be opened with the arrow keys", async () => {
            api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
            vi.spyOn(console, "warn").mockImplementation(() => undefined);
            await mountAs(sharedAs("link", 4, { version: 3 }));
            await openSheet();
            byTestId("artifactPreview")?.click();
            await vi.waitFor(() => expect(api.fetchArtifact).toHaveBeenLastCalledWith(ID, CHAT, 3, "lookup"));
            await vi.waitFor(() => expect(byTestId("artifactPreviewPublished")).not.toBeNull());
            (byTestId("artifactPreviewPublished") as HTMLElement).focus();
            // Version 4 cannot be opened now
            api.fetchArtifact.mockRejectedValue(new api.ArtifactRequestError(0, "offline"));
            document.activeElement?.dispatchEvent(
                new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })
            );
            await vi.waitFor(() => expect(byTestId("artifactSwitchFailed")).not.toBeNull());
            // Published is selected again and is the Tab stop: the focus is on it, not on the side that did not open
            const published = byTestId("artifactPreviewPublished") as HTMLButtonElement;
            expect(published.getAttribute("aria-checked")).toBe("true");
            await vi.waitFor(() => expect(document.activeElement).toBe(published));
            expect(published.tabIndex).toBe(0);
        });

        it("offers Back to latest, not a Publish changes that does nothing, in the Share menu on an older version", async () => {
            api.fetchArtifactVersions.mockResolvedValue([change(5, "Added a map"), change(4, "Moved demos to 6 PM")]);
            await mountAs(sharedAs("link", 4, { version: 3 }));
            // The sheet read the versions: version 5 is there, and the owner is on 4
            await openSheet();
            await openShareMenu();
            expect(byTestId("shareStrip")).not.toBeNull();
            expect(byTestId("artifactDraftPublish")).toBeNull();
            byTestId("artifactDraftBackToLatest")?.click();
            await vi.waitFor(() => expect(api.fetchArtifact).toHaveBeenLastCalledWith(ID, CHAT, 5, "window"));
            // On the latest it is Publish changes again
            await vi.waitFor(() => expect(byTestId("artifactDraftPublish")).not.toBeNull());
            expect(byTestId("artifactDraftBackToLatest")).toBeNull();
            expect(api.publishArtifact).not.toHaveBeenCalled();
        });

        it("does not show a copy that failed before this publish as this receipt's own when it answers late", async () => {
            let denyCopy: (error: unknown) => void = () => undefined;
            const writeText = vi.fn(
                () =>
                    new Promise<void>((_resolve, reject) => {
                        denyCopy = reject;
                    })
            );
            Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
            api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
            await mountAs(sharedAs("link", 4, { version: 3 }));
            // Copy link was asked for in Share, and the browser has not answered
            await openShareMenu();
            byTestId("artifactCopyLink")?.click();
            await tick();
            expect(writeText).toHaveBeenCalledTimes(1);
            // The owner publishes meanwhile, and the receipt shows
            api.publishArtifact.mockResolvedValue(published4());
            byTestId("artifactDraftPublish")?.click();
            await vi.waitFor(() => expect(byTestId("shareStrip")).toBeNull());
            // The earlier copy is refused now: the panel does not claim that copying failed
            denyCopy(new Error("denied"));
            await tick();
            await tick();
            expect(byTestId("artifactLinkText")).toBeNull();
        });

        describe("a question that is closed while its request is on its way", () => {
            /** On the latest version, with changes to publish: the sheet, where Unpublish is. */
            async function mountLatest() {
                api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
                const website = await mountAs(sharedAs("link", 4, { version: 3 }));
                await openSheet();
                return website;
            }
            /** An earlier version, where Restore is offered. */
            async function goOlder(website: { version: { set: (version: number) => void } }) {
                website.version.set(3);
                await vi.waitFor(() => expect(byTestId("artifactRestore")).not.toBeNull());
            }
            const escape = () => {
                (document.activeElement ?? document.body).dispatchEvent(
                    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
                );
            };

            it("does not close a Restore question that was opened after Unpublish was confirmed and dismissed", async () => {
                const website = await mountLatest();
                let unpublished: (value: unknown) => void = () => undefined;
                api.unpublishArtifact.mockImplementation(
                    () =>
                        new Promise((resolve) => {
                            unpublished = resolve;
                        })
                );
                byTestId("artifactUnpublish")?.click();
                await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).not.toBeNull());
                byTestId("artifactUnpublishYes")?.click();
                await vi.waitFor(() => expect(api.unpublishArtifact).toHaveBeenCalled());
                escape();
                await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).toBeNull());
                await goOlder(website);
                byTestId("artifactRestore")?.click();
                await vi.waitFor(() => expect(byTestId("artifactRestoreConfirm")).not.toBeNull());

                unpublished({ ...sharedAs("link", 4).artifact, published: null });
                await tick();
                await tick();
                // The question the owner is looking at stays
                expect(byTestId("artifactRestoreConfirm")).not.toBeNull();
                escape();
                await vi.waitFor(() => expect(byTestId("artifactRestoreConfirm")).toBeNull());
                // And the page was taken back
                api.fetchArtifact.mockResolvedValue({
                    ...sharedAs("link", 4),
                    version: { ...sharedAs("link", 4).version, number: 4, url: "https://artifacts.test/v4.html" },
                });
                byTestId("artifactOldNote")?.querySelector<HTMLButtonElement>("button")?.click();
                await vi.waitFor(() => expect(byTestId("artifactNotPublished")).not.toBeNull());
            });

            it("does not close an Unpublish question that was opened after Restore was confirmed and dismissed", async () => {
                const website = await mountLatest();
                await goOlder(website);
                let restored: (value: unknown) => void = () => undefined;
                api.restoreArtifactVersion.mockImplementation(
                    () =>
                        new Promise((resolve) => {
                            restored = resolve;
                        })
                );
                byTestId("artifactRestore")?.click();
                await vi.waitFor(() => expect(byTestId("artifactRestoreConfirm")).not.toBeNull());
                byTestId("artifactRestoreYes")?.click();
                await vi.waitFor(() => expect(api.restoreArtifactVersion).toHaveBeenCalled());
                escape();
                await vi.waitFor(() => expect(byTestId("artifactRestoreConfirm")).toBeNull());
                byTestId("artifactOldNote")?.querySelector<HTMLButtonElement>("button")?.click();
                await vi.waitFor(() => expect(byTestId("artifactOldNote")).toBeNull());
                // The sheet is there again on the latest version
                await vi.waitFor(() => expect(byTestId("artifactUnpublish")).not.toBeNull());
                byTestId("artifactUnpublish")?.click();
                await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).not.toBeNull());

                restored({ ...sharedAs("link", 5, { version: 3 }), version: { ...opened(5).version, number: 5 } });
                await tick();
                await tick();
                expect(byTestId("artifactUnpublishConfirm")).not.toBeNull();
            });

            it("says that Unpublish failed even though its question was closed, in the menu that is open", async () => {
                vi.spyOn(console, "warn").mockImplementation(() => undefined);
                await mountLatest();
                let failed: (error: unknown) => void = () => undefined;
                api.unpublishArtifact.mockImplementation(
                    () =>
                        new Promise((_resolve, reject) => {
                            failed = reject;
                        })
                );
                byTestId("artifactUnpublish")?.click();
                await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).not.toBeNull());
                byTestId("artifactUnpublishYes")?.click();
                await vi.waitFor(() => expect(api.unpublishArtifact).toHaveBeenCalled());
                escape();
                await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).toBeNull());
                failed(new api.ArtifactRequestError(0, "offline"));
                await vi.waitFor(() => expect(byTestId("artifactUnpublishFailedMenu")).not.toBeNull());
                // With the sheet closed too, it is told in the window itself
                document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
                await vi.waitFor(() => expect(byTestId("artifactPublishSheet")).toBeNull());
                await vi.waitFor(() => expect(byTestId("artifactUnpublishFailed")).not.toBeNull());
                // The page is still published
                expect(byTestId("artifactNotPublished")).toBeNull();
            });
        });

        it("lets the owner try Unpublish again from the note in the window, and clears the note when they open something else", async () => {
            vi.spyOn(console, "warn").mockImplementation(() => undefined);
            api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
            await mountAs(sharedAs("link", 4, { version: 3 }));
            await openSheet();
            let failed: (error: unknown) => void = () => undefined;
            api.unpublishArtifact.mockImplementation(
                () =>
                    new Promise((_resolve, reject) => {
                        failed = reject;
                    })
            );
            byTestId("artifactUnpublish")?.click();
            await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).not.toBeNull());
            byTestId("artifactUnpublishYes")?.click();
            await vi.waitFor(() => expect(api.unpublishArtifact).toHaveBeenCalled());
            (document.activeElement ?? document.body).dispatchEvent(
                new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
            );
            await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).toBeNull());
            failed(new api.ArtifactRequestError(0, "offline"));
            await vi.waitFor(() => expect(byTestId("artifactUnpublishFailedMenu")).not.toBeNull());
            document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
            await vi.waitFor(() => expect(byTestId("artifactUnpublishFailed")).not.toBeNull());
            // Try again asks the question again, and the note is gone
            byTestId("artifactUnpublishFailedRetry")?.click();
            await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).not.toBeNull());
            expect(byTestId("artifactUnpublishFailed")).toBeNull();
            expect(byTestId("artifactUnpublishConfirm")?.querySelector('[role="alert"]')).toBeNull();
        });

        it("puts the note that Unpublish failed away when the owner goes on to another version", async () => {
            vi.spyOn(console, "warn").mockImplementation(() => undefined);
            api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
            const website = await mountAs(sharedAs("link", 4, { version: 3 }));
            await openSheet();
            api.unpublishArtifact.mockRejectedValue(new api.ArtifactRequestError(0, "offline"));
            byTestId("artifactUnpublish")?.click();
            await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).not.toBeNull());
            byTestId("artifactUnpublishYes")?.click();
            // Failed with its question still open: told in the question, and the owner closes it
            await vi.waitFor(() => expect(api.unpublishArtifact).toHaveBeenCalled());
            (document.activeElement ?? document.body).dispatchEvent(
                new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
            );
            await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).toBeNull());
            document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
            await vi.waitFor(() => expect(byTestId("artifactUnpublishFailed")).not.toBeNull());
            website.version.set(3);
            await vi.waitFor(() => expect(byTestId("artifactOldNote")).not.toBeNull());
            // Back to the latest version: the note was about something the owner has moved on from
            byTestId("artifactOldNote")?.querySelector<HTMLButtonElement>("button")?.click();
            await vi.waitFor(() => expect(byTestId("artifactUnpublishFailed")).toBeNull());
        });

        it("does not bring back a publication that a sharing change cleared when an older answer comes late", async () => {
            // The version on its way is the latest, so that once it is on screen the link can be picked again
            const live = sharedAs("link", 3, { version: 3 });
            const website = await mountAs(live, 2);
            await openShareMenu();
            // An opening of another version is on its way (made while the page was published)
            let answer: (value: unknown) => void = () => undefined;
            api.fetchArtifact.mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        answer = resolve;
                    })
            );
            website.version.set(3);
            await tick();
            // The owner makes it Just you, and the server says nothing is published any more
            api.unpublishArtifact.mockResolvedValue({ ...live.artifact, followsLatest: false, published: null });
            api.shareArtifact.mockResolvedValue({
                ...live.artifact,
                openScope: "me",
                followsLatest: false,
                published: null,
            });
            api.fetchArtifact.mockResolvedValue({
                ...live,
                artifact: { ...live.artifact, openScope: "me", followsLatest: false, published: null },
                version: { ...live.version, number: 3, url: "https://artifacts.test/v3.html" },
            });
            await stopSharing("artifactOpenMe");
            await vi.waitFor(() => expect(api.shareArtifact).toHaveBeenCalled());
            await tick();
            answer({ ...live, version: { ...live.version, number: 3, url: "https://artifacts.test/v3.html" } });
            await vi.waitFor(() =>
                expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v3.html")
            );
            // Back to the link: the answer to that does not say what is published, so the window's own record is used
            const bare: Record<string, unknown> = { ...live.artifact, openScope: "link", followsLatest: false };
            delete bare.published;
            api.shareArtifact.mockResolvedValue(bare);
            // Out of Just you its files move again: the version on show is asked for, and the server says what it holds
            api.fetchArtifact.mockResolvedValue({
                ...live,
                artifact: { ...live.artifact, followsLatest: false, published: null },
                version: { ...live.version, number: 3, url: "https://artifacts.test/v3.html" },
            });
            api.publishArtifact.mockReturnValue(
                new Promise(() => {
                    // Never answers
                })
            );
            await pick("artifactOpenLink");
            await vi.waitFor(() => expect(api.publishArtifact).toHaveBeenCalled());
            expect(api.shareArtifact).toHaveBeenCalledTimes(2);
            expect(access()).toBe("chat");
            expect(byTestId("artifactCopyLink")).toBeNull();
        });

        it("names the question about taking the page back, and moves keyboard focus into it", async () => {
            api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
            await mountAs(sharedAs("link", 4, { version: 3 }));
            await openSheet();
            byTestId("artifactUnpublish")?.click();
            await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).not.toBeNull());
            const dialog = byTestId("artifactUnpublishConfirm") as HTMLElement;
            const titleId = dialog.getAttribute("aria-labelledby") ?? "";
            expect(titleId).not.toBe("");
            // The name is the question's own title, inside it
            expect(dialog.querySelector(`[id="${titleId}"]`)).not.toBeNull();
            await vi.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
        });

        describe("the question about taking the page back works from the keyboard", () => {
            async function openQuestion() {
                api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
                await mountAs(sharedAs("link", 4, { version: 3 }));
                await openSheet();
                byTestId("artifactUnpublish")?.click();
                await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).not.toBeNull());
                const dialog = byTestId("artifactUnpublishConfirm") as HTMLElement;
                await vi.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
                return dialog;
            }
            const key = (dialog: HTMLElement, init: KeyboardEventInit) => {
                const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
                (document.activeElement ?? dialog).dispatchEvent(event);
                return event;
            };

            it("closes on Escape, and nothing is unpublished", async () => {
                const dialog = await openQuestion();
                key(dialog, { key: "Escape" });
                await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).toBeNull());
                expect(api.unpublishArtifact).not.toHaveBeenCalled();
            });

            it("keeps Tab between its buttons, forward and back", async () => {
                const dialog = await openQuestion();
                const buttons = [...dialog.querySelectorAll<HTMLButtonElement>("button:not([disabled])")];
                expect(buttons.length).toBeGreaterThan(1);
                const first = buttons[0];
                const last = buttons[buttons.length - 1];
                last.focus();
                expect(key(dialog, { key: "Tab" }).defaultPrevented).toBe(true);
                expect(document.activeElement).toBe(first);
                expect(key(dialog, { key: "Tab", shiftKey: true }).defaultPrevented).toBe(true);
                expect(document.activeElement).toBe(last);
            });

            it("gives focus back to Share when it closes with the focus in it", async () => {
                const dialog = await openQuestion();
                (dialog.querySelector("button") as HTMLButtonElement).click();
                await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).toBeNull());
                await vi.waitFor(() => expect(document.activeElement).toBe(byTestId("artifactShare")));
            });

            it("keeps the focus in the question while Yes is working, so Esc and Tab still reach it and focus goes back after", async () => {
                let finish: (value: unknown) => void = () => undefined;
                api.unpublishArtifact.mockImplementation(
                    () =>
                        new Promise((resolve) => {
                            finish = resolve;
                        })
                );
                const dialog = await openQuestion();
                const buttons = [...dialog.querySelectorAll<HTMLButtonElement>("button")];
                const yes = byTestId("artifactUnpublishYes") as HTMLButtonElement;
                yes.focus();
                yes.click();
                await vi.waitFor(() => expect(yes.disabled).toBe(true));
                // Yes is disabled now (a browser drops the focus from a disabled button): the focus is on Cancel, inside the question
                expect(document.activeElement).toBe(buttons[0]);
                expect(key(dialog, { key: "Tab" }).defaultPrevented).toBe(true);
                expect(document.activeElement).toBe(buttons[0]);
                key(dialog, { key: "Escape" });
                await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).toBeNull());
                await vi.waitFor(() => expect(document.activeElement).toBe(byTestId("artifactShare")));
                finish({ ...sharedAs("link", 4).artifact, published: null });
            });

            it("does not pull focus into the window when it closes while the person is somewhere else", async () => {
                await openQuestion();
                const elsewhere = document.createElement("input");
                document.body.appendChild(elsewhere);
                try {
                    elsewhere.focus();
                    // Closed from outside it (the page behind it asked it to)
                    (document.querySelector(".scrim") as HTMLElement).click();
                    await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).toBeNull());
                    await tick();
                    await tick();
                    expect(document.activeElement).toBe(elsewhere);
                } finally {
                    elsewhere.remove();
                }
            });
        });

        it("does not show an old failed copy as the receipt's own after Publish changes", async () => {
            Object.defineProperty(navigator, "clipboard", {
                value: { writeText: vi.fn(() => Promise.reject(new Error("denied"))) },
                configurable: true,
            });
            api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
            await mountAs(sharedAs("link", 4, { version: 3 }));
            // Copy link was refused in the Share menu, and the link shows to copy by hand
            await openShareMenu();
            byTestId("artifactCopyLink")?.click();
            await vi.waitFor(() => expect(byTestId("artifactLinkText")).not.toBeNull());
            byTestId("artifactShare")?.click();
            await vi.waitFor(() => expect(byTestId("artifactShareMenu")).toBeNull());
            await openSheet();
            api.publishArtifact.mockResolvedValue({
                ...sharedAs("link", 4).artifact,
                published: { version: 4, at: AT },
            });
            byTestId("artifactPublishChanges")?.click();
            await vi.waitFor(() => expect(byTestId("artifactReceipt")).not.toBeNull());
            await tick();
            // This publish copied nothing: the receipt must not carry the earlier "could not copy"
            expect(byTestId("artifactReceiptLinkText")).toBeNull();
        });

        it('offers no way back once "Stop sharing" is pressed, by button or by Escape, until Orbit answers', async () => {
            let answer: (artifact: unknown) => void = () => undefined;
            api.unpublishArtifact.mockReturnValue(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
            api.shareArtifact.mockResolvedValue({ ...sharedAs("chat", 4).artifact });
            await mountAs(sharedAs("link", 4, { version: 4 }));
            await openShareMenu();
            await stopSharing("artifactOpenChat");
            const keep = byTestId("shareStopKeep") as HTMLButtonElement;
            expect(keep.disabled).toBe(true);
            keep.click();
            byTestId("sharePanel")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            await tick();
            expect(byTestId("shareStopList")).not.toBeNull();
            answer({ ...sharedAs("chat", 4).artifact, published: null });
            await vi.waitFor(() => expect(access()).toBe("chat"));
            expect(byTestId("shareStopList")).toBeNull();
        });

        it('keeps "Just you" as chosen inside its chat: where files cannot be private it says so, and never picks the chat', async () => {
            vi.spyOn(console, "warn").mockImplementation(() => undefined);
            api.unpublishArtifact.mockResolvedValue({ ...sharedAs("link", 4).artifact, published: null });
            api.shareArtifact.mockRejectedValue(new api.ArtifactRequestError(409, "private_files_not_configured"));
            await mountAs(sharedAs("link", 4, { version: 4 }));
            await openShareMenu();
            await stopSharing("artifactOpenMe");
            await vi.waitFor(() => expect(byTestId("shareFailed")).not.toBeNull());
            expect(api.shareArtifact).toHaveBeenCalledTimes(1);
            expect(api.shareArtifact).toHaveBeenCalledWith(ID, { openScope: "me" }, CHAT);
        });

        it("takes the link back when who can open it is narrowed, also with nothing new to publish, and asks first", async () => {
            api.unpublishArtifact.mockResolvedValue({ ...sharedAs("link", 4).artifact, published: null });
            api.shareArtifact.mockResolvedValue({ ...sharedAs("chat", 4).artifact });
            await mountAs(sharedAs("link", 4, { version: 4 }));
            await openShareMenu();
            expect(linkState()).toBe("published");
            await pick("artifactOpenChat");
            await vi.waitFor(() => expect(byTestId("shareStopList")).not.toBeNull());
            // Asked first, and cancel changes nothing
            byTestId("shareStopKeep")?.click();
            await tick();
            expect(api.unpublishArtifact).not.toHaveBeenCalled();
            expect(api.shareArtifact).not.toHaveBeenCalled();
            await stopSharing("artifactOpenChat");
            expect(api.unpublishArtifact).toHaveBeenCalledWith(ID, CHAT);
            await vi.waitFor(() => expect(access()).toBe("chat"));
            expect(api.shareArtifact).toHaveBeenCalledWith(ID, { openScope: "chat" }, CHAT);
            expect(byTestId("artifactNotPublished")).toBeNull();
        });

        it("offers Unpublish to nobody but the owner in the Share menu", async () => {
            await mountAs(sharedAs("link", 4, { version: 4 }, false));
            // Someone who is not the owner has no Share menu entry for it at all
            expect(byTestId("artifactUnpublishShare")).toBeNull();
            expect(byTestId("artifactShare")).toBeNull();
        });

        it("takes the page back from visitors only after asking, at once, and says it is not published", async () => {
            api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
            let answered: (artifact: unknown) => void = () => {};
            api.unpublishArtifact.mockReturnValue(
                new Promise((resolve) => {
                    answered = resolve;
                })
            );
            await mountAs(sharedAs("link", 4, { version: 3 }));
            await openSheet();

            byTestId("artifactUnpublish")?.click();
            await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).not.toBeNull());
            expect(api.unpublishArtifact).not.toHaveBeenCalled();

            byTestId("artifactUnpublishYes")?.click();
            await tick();
            expect(api.unpublishArtifact).toHaveBeenCalledWith(ID, CHAT);
            answered({ ...sharedAs("link", 4).artifact, published: null });
            await vi.waitFor(() => expect(byTestId("artifactUnpublishConfirm")).toBeNull());
            expect(byTestId("artifactPublishSheet")).toBeNull();
            // The bar says Only you and this chat can open it, with Publish to put it back
            expect(byTestId("artifactNotPublished")).not.toBeNull();
            expect(byTestId("artifactUnpublished")).toBeNull();
        });

        it("asks again, and leaves the page published, when Unpublish fails", async () => {
            api.fetchArtifactVersions.mockResolvedValue([change(4, "Moved demos to 6 PM")]);
            api.unpublishArtifact.mockRejectedValue(new api.ArtifactRequestError(0, "offline"));
            vi.spyOn(console, "warn").mockImplementation(() => undefined);
            await mountAs(sharedAs("link", 4, { version: 3 }));
            await openSheet();
            byTestId("artifactUnpublish")?.click();
            await vi.waitFor(() => expect(byTestId("artifactUnpublishYes")).not.toBeNull());
            byTestId("artifactUnpublishYes")?.click();
            await vi.waitFor(() =>
                expect(byTestId("artifactUnpublishConfirm")?.querySelector('[role="alert"]')).not.toBeNull()
            );
            expect(byTestId("artifactPublishSheet")).not.toBeNull();
        });

        it("shows no bar when it is only for its chat, or to someone who is not the owner", async () => {
            api.fetchArtifact.mockResolvedValue(sharedAs("chat", 4, { version: 3 }));
            mountWindow(4);
            await vi.waitFor(() => expect(byTestId("artifactShare")).not.toBeNull());
            expect(byTestId("artifactUnpublished")).toBeNull();
            expect(byTestId("artifactNotPublished")).toBeNull();
            component?.$destroy();
            api.fetchArtifact.mockResolvedValue(sharedAs("link", 4, { version: 3 }, false));
            mountWindow(4);
            await vi.waitFor(() => expect(byTestId("artifactFrame")).not.toBeNull());
            expect(byTestId("artifactUnpublished")).toBeNull();
            expect(byTestId("artifactNotPublished")).toBeNull();
            expect(byTestId("artifactShare")).toBeNull();
        });

        describe("someone who has the page open", () => {
            const visitor = (latest: number) => {
                const answer = sharedAs("link", latest, undefined, false);
                return { ...answer, you: { ...answer.you, inChat: false } };
            };
            beforeEach(() => {
                vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
            });
            afterEach(() => {
                vi.useRealTimers();
            });
            const settle = async (ms = 0) => {
                await vi.advanceTimersByTimeAsync(ms);
                await tick();
            };

            it("is told when its owner published something else, with Load update, and is never swapped by itself", async () => {
                api.fetchArtifact.mockResolvedValue(visitor(3));
                mountWindow();
                await settle();
                expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v3.html");
                expect(byTestId("artifactUpdateAvailable")).toBeNull();

                // Nothing changed at the next look
                await settle(20_000);
                expect(byTestId("artifactUpdateAvailable")).toBeNull();

                api.fetchArtifact.mockResolvedValue(visitor(4));
                await settle(20_000);
                expect(byTestId("artifactUpdateAvailable")).not.toBeNull();
                // The page on show stays as it was
                expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v3.html");

                byTestId("artifactLoadUpdate")?.click();
                await settle();
                expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v4.html");
                expect(byTestId("artifactUpdateAvailable")).toBeNull();
                expect(byTestId("artifactOnLatest")).not.toBeNull();
                await settle(5_000);
                expect(byTestId("artifactOnLatest")).toBeNull();
            });

            it("does not say it is on the latest when the update could not be loaded", async () => {
                api.fetchArtifact.mockResolvedValue(visitor(3));
                mountWindow();
                await settle();
                api.fetchArtifact.mockResolvedValue(visitor(4));
                await settle(20_000);
                expect(byTestId("artifactUpdateAvailable")).not.toBeNull();

                vi.spyOn(console, "warn").mockImplementation(() => undefined);
                api.fetchArtifact.mockRejectedValue(new api.ArtifactRequestError(0, "offline"));
                byTestId("artifactLoadUpdate")?.click();
                await settle();
                // The page on show is still the old one, and nothing claims otherwise
                expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v3.html");
                expect(byTestId("artifactOnLatest")).toBeNull();
            });

            it("is told the page is taken back when Load update finds it gone, and not left with an old page and a vague error", async () => {
                api.fetchArtifact.mockResolvedValue(visitor(3));
                mountWindow();
                await settle();
                api.fetchArtifact.mockResolvedValue(visitor(4));
                await settle(20_000);
                expect(byTestId("artifactUpdateAvailable")).not.toBeNull();

                api.fetchArtifact.mockRejectedValue(new api.ArtifactRequestError(404, "unpublished"));
                byTestId("artifactLoadUpdate")?.click();
                await settle();
                expect(byTestId("artifactOff")).not.toBeNull();
                expect(byTestId("artifactFrame")).toBeNull();
                expect(byTestId("artifactSwitchFailed")).toBeNull();
            });

            it("puts the page away with plain wording, not blaming its owner, when Load update finds only a generic not found", async () => {
                api.fetchArtifact.mockResolvedValue(visitor(3));
                mountWindow();
                await settle();
                api.fetchArtifact.mockResolvedValue(visitor(4));
                await settle(20_000);
                api.fetchArtifact.mockRejectedValue(new api.ArtifactRequestError(404, "not_found"));
                byTestId("artifactLoadUpdate")?.click();
                await settle();
                expect(byTestId("artifactOff")).toBeNull();
                expect(byTestId("artifactFrame")).toBeNull();
                expect(byTestId("artifactFailed")?.getAttribute("data-failure")).toBe("gone");
            });

            it("is not told the page is taken back by a look that was on its way when Load update started", async () => {
                api.fetchArtifact.mockResolvedValue(visitor(3));
                mountWindow();
                await settle();
                api.fetchArtifact.mockResolvedValue(visitor(4));
                await settle(20_000);
                expect(byTestId("artifactUpdateAvailable")).not.toBeNull();

                // The next look leaves, and is slow: it will find the page not there (that was true when it was made)
                let failLook: (error: unknown) => void = () => undefined;
                api.fetchArtifact.mockImplementationOnce(
                    () =>
                        new Promise((_resolve, reject) => {
                            failLook = reject;
                        })
                );
                await settle(20_000);
                // Its owner published again, and the visitor taps Load update: that opening is slow too
                let finish: (value: unknown) => void = () => undefined;
                api.fetchArtifact.mockImplementationOnce(
                    () =>
                        new Promise((resolve) => {
                            finish = resolve;
                        })
                );
                byTestId("artifactLoadUpdate")?.click();
                await settle();
                // The look answers while that opening is still on its way: it must not put the page away
                failLook(new api.ArtifactRequestError(404, "unpublished"));
                await settle();
                finish(visitor(4));
                await settle();
                expect(byTestId("artifactOff")).toBeNull();
                expect(byTestId("artifactFailed")).toBeNull();
                expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v4.html");
            });

            it("ignores a late look about a page that was opened again since: it does not take back what Load update just reopened", async () => {
                api.fetchArtifact.mockResolvedValue(visitor(3));
                mountWindow();
                await settle();
                api.fetchArtifact.mockResolvedValue(visitor(4));
                await settle(20_000);
                expect(byTestId("artifactUpdateAvailable")).not.toBeNull();

                // The next look leaves, and is slow
                let fail: (error: unknown) => void = () => undefined;
                api.fetchArtifact.mockImplementationOnce(
                    () =>
                        new Promise((_resolve, reject) => {
                            fail = reject;
                        })
                );
                await settle(20_000);
                // Meanwhile its owner published version 3 again, and the visitor reloads: the same number is on show again
                api.fetchArtifact.mockResolvedValue(visitor(3));
                byTestId("artifactLoadUpdate")?.click();
                await settle();
                expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v3.html");
                // The late answer says it was not there when that look was made
                fail(new api.ArtifactRequestError(404, "not_found"));
                await settle();
                expect(byTestId("artifactOff")).toBeNull();
                expect(heldAddress(byTestId("artifactFrame"))).toBe("https://artifacts.test/v3.html");
            });

            it("is told at once that the page isn't published any more, when its owner took it back", async () => {
                api.fetchArtifact.mockResolvedValue(visitor(3));
                mountWindow();
                await settle();
                expect(byTestId("artifactFrame")).not.toBeNull();

                api.fetchArtifact.mockRejectedValue(new api.ArtifactRequestError(404, "unpublished"));
                await settle(20_000);
                expect(byTestId("artifactOff")).not.toBeNull();
                expect(byTestId("artifactFrame")).toBeNull();
                expect(byTestId("artifactFailed")).toBeNull();
            });

            it("takes a page that is not found away without saying its owner did it", async () => {
                api.fetchArtifact.mockResolvedValue(visitor(3));
                mountWindow();
                await settle();
                expect(byTestId("artifactFrame")).not.toBeNull();

                api.fetchArtifact.mockRejectedValue(new api.ArtifactRequestError(404, "not_found"));
                await settle(20_000);
                expect(byTestId("artifactOff")).toBeNull();
                expect(byTestId("artifactFrame")).toBeNull();
                expect(byTestId("artifactFailed")?.getAttribute("data-failure")).toBe("gone");
            });

            it("does not ask for anything when the owner has the page open, and a look that cannot be made is not news", async () => {
                api.fetchArtifact.mockResolvedValue(sharedAs("link", 3, { version: 3 }));
                mountWindow();
                await settle();
                const asked = api.fetchArtifact.mock.calls.length;
                await settle(60_000);
                expect(api.fetchArtifact.mock.calls.length).toBe(asked);
                component?.$destroy();

                api.fetchArtifact.mockResolvedValue(visitor(3));
                mountWindow();
                await settle();
                api.fetchArtifact.mockRejectedValue(new api.ArtifactRequestError(0, "offline"));
                await settle(20_000);
                expect(byTestId("artifactFrame")).not.toBeNull();
                expect(byTestId("artifactOff")).toBeNull();
                expect(byTestId("artifactUpdateAvailable")).toBeNull();
            });
        });
    });

    async function openShareMenu() {
        await vi.waitFor(() => expect(byTestId("artifactShare")).not.toBeNull());
        byTestId("artifactShare")?.click();
        await vi.waitFor(() => expect(byTestId("artifactShareMenu")).not.toBeNull());
    }

    /** The panel's "Who can open it" page, from wherever Share is. */
    async function openWho() {
        if (!byTestId("artifactShareMenu")) await openShareMenu();
        if (!byTestId("artifactOpenLink")) {
            await vi.waitFor(() => expect(byTestId("shareAccess")).not.toBeNull());
            byTestId("shareAccess")?.click();
        }
        await vi.waitFor(() => expect(byTestId("artifactOpenLink")).not.toBeNull());
    }

    /** Taps one of its rows, which saves it and goes back to the panel. */
    async function pick(row: "artifactOpenMe" | "artifactOpenChat" | "artifactOpenLink") {
        await openWho();
        byTestId(row)?.click();
        await tick();
    }

    /** A tap that takes the link from someone is asked first: this says yes. */
    async function stopSharing(row: "artifactOpenMe" | "artifactOpenChat" = "artifactOpenChat") {
        await pick(row);
        await vi.waitFor(() => expect(byTestId("shareStopYes")).not.toBeNull());
        byTestId("shareStopYes")?.click();
        await tick();
    }

    /** What the panel says about who can open it: "published", "notPublished" or "live" for the link. */
    const linkState = () => byTestId("shareAccess")?.getAttribute("data-published") ?? null;
    const access = () => byTestId("shareAccess")?.getAttribute("data-access") ?? null;

    it("names the people in the nearby chat it was made in while the owner is in it, and asks nothing about changes", async () => {
        api.fetchArtifact.mockResolvedValue(opened(3));
        mountWindow(3);
        await openShareMenu();
        // The one line on the panel names them, and so does the row on the page behind it
        expect(access()).toBe("chat");
        await vi.waitFor(() => expect(byTestId("shareAccess")?.textContent).toContain("Laura, Sam, Omar"));
        await openWho();
        expect(byTestId("artifactOpenChatPeople")?.textContent).toBe("Laura, Sam, Omar");
        expect(nearby.nearbyPeopleNames).toHaveBeenCalledWith("bubble");
        expect(byTestId("artifactOpenJustYou")).toBeNull();
        expect(byTestId("artifactChangeOwner")).toBeNull();
        expect(byTestId("artifactChangeOpeners")).toBeNull();
    });

    it("reads Just you when the owner is not in the nearby chat it was made in", async () => {
        api.fetchArtifact.mockResolvedValue(opened(3, 3, "app", true, "nearby", false));
        mountWindow(3);
        await openShareMenu();
        expect(access()).toBe("off");
        await openWho();
        expect(byTestId("artifactOpenJustYou")).not.toBeNull();
        expect(byTestId("artifactOpenChatPeople")).toBeNull();
        expect(nearby.nearbyPeopleNames).not.toHaveBeenCalled();
        // Saved as before: the same choice, under the words that are true for it now
        expect(byTestId("artifactOpenChat")?.getAttribute("aria-checked")).toBe("true");
    });

    it("reads Just you for an artifact made in a direct message", async () => {
        api.fetchArtifact.mockResolvedValue(opened(3, 3, "app", true, "dm", false));
        mountWindow(3);
        await openWho();
        expect(byTestId("artifactOpenJustYou")).not.toBeNull();
        expect(byTestId("artifactOpenChatPeople")).toBeNull();
    });

    it("opens the device's share sheet beside Copy link, and copies only when the sheet cannot open", async () => {
        api.fetchArtifact.mockResolvedValue({
            ...opened(3),
            artifact: { ...opened(3).artifact, openScope: "link", followsLatest: true },
        });
        api.fetchArtifactVersions.mockResolvedValue([]);
        const writeText = vi.fn(() => Promise.resolve());
        Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
        const share = vi.fn(() => Promise.reject(new DOMException("closed", "AbortError")));
        Object.defineProperty(navigator, "share", { value: share, configurable: true });
        try {
            mountWindow(3);
            await vi.waitFor(() => expect(byTestId("artifactShare")).not.toBeNull());
            byTestId("artifactShare")?.click();
            await vi.waitFor(() => expect(byTestId("artifactShareLink")).not.toBeNull());
            expect(byTestId("artifactCopyLink")).not.toBeNull();

            // Closing the sheet copies nothing
            byTestId("artifactShareLink")?.click();
            expect(share).toHaveBeenCalledWith({ title: "Quests board", url: `https://orbit.test/a/${ID}` });
            await tick();
            await tick();
            expect(writeText).not.toHaveBeenCalled();
            expect(byTestId("artifactLinkCopied")).toBeNull();

            // A sheet that cannot open copies instead, so the tap never does nothing
            share.mockImplementation(() => Promise.reject(new DOMException("blocked", "NotAllowedError")));
            byTestId("artifactShareLink")?.click();
            await vi.waitFor(() => expect(byTestId("artifactLinkCopied")).not.toBeNull());
            expect(writeText).toHaveBeenCalledWith(`https://orbit.test/a/${ID}`);
        } finally {
            Reflect.deleteProperty(navigator, "share");
        }
    });

    it("keeps Copy link alone where the device has no share sheet", async () => {
        api.fetchArtifact.mockResolvedValue({
            ...opened(3),
            artifact: { ...opened(3).artifact, openScope: "link", followsLatest: true },
        });
        api.fetchArtifactVersions.mockResolvedValue([]);
        mountWindow(3);
        await vi.waitFor(() => expect(byTestId("artifactShare")).not.toBeNull());
        byTestId("artifactShare")?.click();
        await vi.waitFor(() => expect(byTestId("artifactCopyLink")).not.toBeNull());
        expect(byTestId("artifactShareLink")).toBeNull();
    });

    describe("Just you (game #1994)", () => {
        const DM = { kind: "dm" as const, chatKind: "dm" };
        /** The artifact as its owner opens it, shared as `openScope`; made in a direct message unless said. */
        function shared(openScope: string, chatKind: string | null = DM.chatKind, inChat = false) {
            const answer = opened(3, 3, "app", true, chatKind, inChat);
            return { ...answer, artifact: { ...answer.artifact, openScope } };
        }
        /** The same, at an address made for that one opening, which stops after `urlLifeMs`. */
        function openedPrivately(pass: string, urlLifeMs: number, urlHasMedia?: boolean) {
            const answer = shared("me");
            const url = `https://orbit.test/af/${pass}/3/index.html`;
            return {
                ...answer,
                version: { ...answer.version, url, urlLifeMs, ...(urlHasMedia ? { urlHasMedia } : {}) },
            };
        }
        const srcOfFrame = () => heldAddress(byTestId("artifactFrame"));

        afterEach(() => {
            vi.useRealTimers();
        });

        it("is the first choice in the chat it was made in, saved at once, and the page opens again where its files went", async () => {
            api.fetchArtifact.mockResolvedValue(opened(3));
            api.shareArtifact.mockResolvedValue({ ...opened(3).artifact, openScope: "me" });
            mountWindow(3);
            await openWho();
            const rows = [...(byTestId("artifactShareMenu")?.querySelectorAll('[role="radio"]') ?? [])];
            expect(rows.map((row) => row.getAttribute("data-testid"))).toEqual([
                "artifactOpenMe",
                "artifactOpenChat",
                "artifactOpenLink",
            ]);
            expect(byTestId("artifactOpenMe")?.getAttribute("aria-checked")).toBe("false");
            expect(byTestId("artifactOpenChat")?.getAttribute("aria-checked")).toBe("true");

            api.fetchArtifact.mockResolvedValue(openedPrivately("PASS1", 600_000));
            byTestId("artifactOpenMe")?.click();
            await tick();
            expect(api.shareArtifact).toHaveBeenCalledWith(ID, { openScope: "me" }, { kind: "nearby", ref: "bubble" });
            await vi.waitFor(() => expect(access()).toBe("off"));
            // Nothing was published and it is in no Library: there is nothing to ask before this
            expect(byTestId("shareStopList")).toBeNull();
            // The address it had stops with the switch: the version on show is asked for again, and drawn from the new one
            await vi.waitFor(() => expect(srcOfFrame()).toBe("https://orbit.test/af/PASS1/3/index.html"));
            expect(api.fetchArtifact).toHaveBeenCalledTimes(2);
            expect(api.fetchArtifact).toHaveBeenLastCalledWith(ID, { kind: "nearby", ref: "bubble" }, 3);
            // The panel stayed open through it
            expect(byTestId("artifactShareMenu")).not.toBeNull();
        });

        it("opens the page again at the bucket's address when its owner widens it", async () => {
            api.fetchArtifact.mockResolvedValue({
                ...openedPrivately("PASS1", 600_000),
                artifact: { ...shared("me", "nearby", true).artifact },
                you: shared("me", "nearby", true).you,
            });
            api.shareArtifact.mockResolvedValue({ ...opened(3).artifact, openScope: "chat" });
            mountWindow(3);
            await openWho();
            expect(byTestId("artifactOpenMe")?.getAttribute("aria-checked")).toBe("true");

            api.fetchArtifact.mockResolvedValue(opened(3));
            byTestId("artifactOpenChat")?.click();
            await vi.waitFor(() => expect(srcOfFrame()).toBe("https://artifacts.test/v3.html"));
            expect(api.shareArtifact).toHaveBeenCalledWith(
                ID,
                { openScope: "chat" },
                { kind: "nearby", ref: "bubble" }
            );
        });

        it.each(["chat", "me"])(
            "stays one choice away from its chat: picked for both ways of keeping it, and a tap on it sends nothing (%s)",
            async (openScope) => {
                api.fetchArtifact.mockResolvedValue(shared(openScope));
                mountWindow(3);
                await openWho();
                expect(byTestId("artifactOpenMe")).toBeNull();
                expect(byTestId("artifactOpenJustYou")).not.toBeNull();
                expect(byTestId("artifactOpenChat")?.getAttribute("aria-checked")).toBe("true");
                expect(byTestId("artifactOpenLink")?.getAttribute("aria-checked")).toBe("false");
                // Its line says nobody else can open it only where that is so: with its chat it says where it stays
                const says = () => byTestId("artifactOpenJustYou")?.textContent ?? "";
                if (openScope === "me") await vi.waitFor(() => expect(says()).toContain("Nobody else can open it"));
                else expect(says()).not.toContain("Nobody else can open it");
                byTestId("artifactOpenChat")?.click();
                await tick();
                expect(api.shareArtifact).not.toHaveBeenCalled();
            }
        );

        it("keeps the file itself to its owner when picked after a link, so what the link gave out stops", async () => {
            api.fetchArtifact.mockResolvedValue(shared("link"));
            api.shareArtifact.mockResolvedValue({ ...shared("me").artifact });
            mountWindow(3);
            await openWho();
            // Never published, so the link opens nothing: it reads as the unshared page of this chat does
            expect(byTestId("artifactOpenChat")?.getAttribute("aria-checked")).toBe("true");
            expect(byTestId("artifactOpenLink")?.getAttribute("aria-checked")).toBe("false");
            expect(byTestId("artifactOpenJustYou")?.textContent).not.toContain("Nobody else can open it");

            api.fetchArtifact.mockResolvedValue(openedPrivately("PASS1", 600_000));
            await pick("artifactOpenChat");
            await vi.waitFor(() => expect(srcOfFrame()).toBe("https://orbit.test/af/PASS1/3/index.html"));
            expect(api.shareArtifact).toHaveBeenCalledTimes(1);
            expect(api.shareArtifact).toHaveBeenCalledWith(ID, { openScope: "me" }, { kind: "nearby", ref: "bubble" });
            expect(byTestId("artifactCopyLink")).toBeNull();
            // The link never opened anything, so nothing is said about links already sent
            expect(document.querySelector(".old-links")).toBeNull();
            await openWho();
            expect(byTestId("artifactOpenChat")?.getAttribute("aria-checked")).toBe("true");
        });

        it.each([
            [503, "private_files_not_configured"],
            [422, "invalid_open_scope"],
        ])(
            "goes back to its chat, as before, where the server cannot keep files private (%i %s)",
            async (status, code) => {
                api.fetchArtifact.mockResolvedValue(shared("link"));
                api.shareArtifact.mockRejectedValueOnce(new api.ArtifactRequestError(status, code));
                api.shareArtifact.mockResolvedValueOnce({ ...shared("chat").artifact });
                mountWindow(3);
                await pick("artifactOpenChat");
                await vi.waitFor(() => expect(api.shareArtifact).toHaveBeenCalledTimes(2));
                expect(api.shareArtifact).toHaveBeenNthCalledWith(
                    1,
                    ID,
                    { openScope: "me" },
                    { kind: "nearby", ref: "bubble" }
                );
                expect(api.shareArtifact).toHaveBeenLastCalledWith(
                    ID,
                    { openScope: "chat" },
                    { kind: "nearby", ref: "bubble" }
                );
                await vi.waitFor(() => expect(byTestId("artifactCopyLink")).toBeNull());
                expect(byTestId("shareFailed")).toBeNull();
                await openWho();
                expect(byTestId("artifactOpenChat")?.getAttribute("aria-checked")).toBe("true");
                // It does not say the file itself is kept, and is still drawn from the address it had
                expect(byTestId("artifactOpenJustYou")?.textContent).not.toContain("Nobody else can open it");
                expect(api.fetchArtifact).toHaveBeenCalledTimes(1);
            }
        );

        it("says so, and saves nothing else, when it cannot be had in the chat it was made in", async () => {
            api.fetchArtifact.mockResolvedValue(opened(3));
            api.shareArtifact.mockRejectedValue(new api.ArtifactRequestError(503, "private_files_not_configured"));
            mountWindow(3);
            await pick("artifactOpenMe");
            await vi.waitFor(() => expect(byTestId("shareFailed")).not.toBeNull());
            expect(api.shareArtifact).toHaveBeenCalledTimes(1);
            await openWho();
            expect(byTestId("artifactOpenMe")?.getAttribute("aria-checked")).toBe("false");
            expect(byTestId("artifactOpenChat")?.getAttribute("aria-checked")).toBe("true");
        });

        it("tells someone in its chat that its owner keeps it private, with nothing to try again", async () => {
            api.fetchArtifact.mockRejectedValue(new api.ArtifactRequestError(404, "kept_private"));
            mountWindow(3);
            await vi.waitFor(() => expect(byTestId("artifactFailed")).not.toBeNull());
            expect(byTestId("artifactFailed")?.getAttribute("data-failure")).toBe("private");
            expect(byTestId("artifactFailed")?.querySelector("button")).toBeNull();
            expect(byTestId("artifactFrame")).toBeNull();
            expect(byTestId("artifactVersions")).toBeNull();
        });

        it("puts away what was showing once it hears its owner made it private", async () => {
            api.fetchArtifact.mockResolvedValue(opened(3, 3, "app", false));
            const website = mountWindow(3);
            await vi.waitFor(() => expect(byTestId("artifactFrame")).not.toBeNull());

            api.fetchArtifact.mockRejectedValue(new api.ArtifactRequestError(404, "kept_private"));
            website.version.set(1);
            await vi.waitFor(() => expect(byTestId("artifactFailed")).not.toBeNull());
            expect(byTestId("artifactFailed")?.getAttribute("data-failure")).toBe("private");
            expect(byTestId("artifactFrame")).toBeNull();
            expect(byTestId("artifactSwitchFailed")).toBeNull();
        });

        it("draws nothing where there is no address, and never from anywhere else", async () => {
            const answer = shared("me");
            api.fetchArtifact.mockResolvedValue({ ...answer, version: { ...answer.version, url: null } });
            mountWindow(3);
            await vi.waitFor(() => expect(byTestId("artifactVersions")).not.toBeNull());
            expect(byTestId("artifactFrame")).toBeNull();
            expect(target.querySelector("img")).toBeNull();
        });

        it("opens a page with songs or pictures beside it again just before its address stops", async () => {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
            api.fetchArtifact.mockResolvedValue(openedPrivately("PASS1", 600_000, true));
            mountWindow(3);
            await vi.waitFor(() => expect(srcOfFrame()).toBe("https://orbit.test/af/PASS1/3/index.html"));
            expect(api.fetchArtifact).toHaveBeenCalledTimes(1);

            api.fetchArtifact.mockResolvedValue(openedPrivately("PASS2", 600_000, true));
            // A minute before a life of ten: not yet at eight
            await vi.advanceTimersByTimeAsync(480_000);
            expect(api.fetchArtifact).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(61_000);
            expect(api.fetchArtifact).toHaveBeenCalledTimes(2);
            expect(api.fetchArtifact).toHaveBeenLastCalledWith(ID, { kind: "nearby", ref: "bubble" }, 3);
            await vi.waitFor(() => expect(srcOfFrame()).toBe("https://orbit.test/af/PASS2/3/index.html"));
            // The buttons never left: it is the same version, at a new address
            expect(byTestId("artifactVersions")).not.toBeNull();

            // And again before the new one stops
            api.fetchArtifact.mockResolvedValue(openedPrivately("PASS3", 600_000, true));
            await vi.advanceTimersByTimeAsync(541_000);
            await vi.waitFor(() => expect(srcOfFrame()).toBe("https://orbit.test/af/PASS3/3/index.html"));
            expect(api.fetchArtifact).toHaveBeenCalledTimes(3);
        });

        it("tries again when the new address cannot be fetched, and puts the page away when it is gone by then", async () => {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
            api.fetchArtifact.mockResolvedValue(openedPrivately("PASS1", 600_000, true));
            mountWindow(3);
            await vi.waitFor(() => expect(srcOfFrame()).toBe("https://orbit.test/af/PASS1/3/index.html"));

            api.fetchArtifact.mockRejectedValue(new api.ArtifactRequestError(0, "offline"));
            await vi.advanceTimersByTimeAsync(541_000);
            expect(api.fetchArtifact).toHaveBeenCalledTimes(2);
            // What is showing stays while it is tried again
            expect(srcOfFrame()).toBe("https://orbit.test/af/PASS1/3/index.html");
            expect(byTestId("artifactFailed")).toBeNull();

            api.fetchArtifact.mockRejectedValue(new api.ArtifactRequestError(404, "not_found"));
            await vi.advanceTimersByTimeAsync(31_000);
            expect(api.fetchArtifact).toHaveBeenCalledTimes(3);
            await vi.waitFor(() => expect(byTestId("artifactFailed")).not.toBeNull());
            expect(byTestId("artifactFailed")?.getAttribute("data-failure")).toBe("gone");
            expect(byTestId("artifactFrame")).toBeNull();
            // Nothing more is asked for
            await vi.advanceTimersByTimeAsync(3_600_000);
            expect(api.fetchArtifact).toHaveBeenCalledTimes(3);
        });

        it("leaves a page with nothing beside it alone, and opens it again only when its frame is drawn again later", async () => {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
            api.fetchArtifact.mockResolvedValue(openedPrivately("PASS1", 600_000));
            api.fetchArtifactCode.mockResolvedValue({
                version: openedPrivately("PASS1", 600_000).version,
                content: "x",
            });
            mountWindow(3);
            await vi.waitFor(() => expect(srcOfFrame()).toBe("https://orbit.test/af/PASS1/3/index.html"));

            // Drawn again while its address works: nothing is asked for
            byTestId("artifactFrame")?.dispatchEvent(new Event("load"));
            await vi.advanceTimersByTimeAsync(3_600_000);
            expect(api.fetchArtifact).toHaveBeenCalledTimes(1);
            expect(srcOfFrame()).toBe("https://orbit.test/af/PASS1/3/index.html");

            // Back from the Code view the game draws it again itself: from a new address, and from nowhere meanwhile
            let fetched: (answer: unknown) => void = () => {};
            api.fetchArtifact.mockReturnValue(
                new Promise((resolve) => {
                    fetched = resolve;
                })
            );
            byTestId("artifactCode")?.click();
            await vi.waitFor(() => expect(byTestId("artifactCodeView")).not.toBeNull());
            byTestId("artifactCode")?.click();
            await vi.waitFor(() => expect(byTestId("artifactCodeView")).toBeNull());
            expect(api.fetchArtifact).toHaveBeenCalledTimes(2);
            expect(byTestId("artifactFrame")).toBeNull();
            fetched(openedPrivately("PASS2", 600_000));
            await vi.waitFor(() => expect(srcOfFrame()).toBe("https://orbit.test/af/PASS2/3/index.html"));

            // The browser draws the frame again after that one stopped too
            api.fetchArtifact.mockResolvedValue(openedPrivately("PASS3", 600_000));
            await vi.advanceTimersByTimeAsync(601_000);
            expect(api.fetchArtifact).toHaveBeenCalledTimes(2);
            byTestId("artifactFrame")?.dispatchEvent(new Event("load"));
            await vi.waitFor(() => expect(srcOfFrame()).toBe("https://orbit.test/af/PASS3/3/index.html"));
            expect(api.fetchArtifact).toHaveBeenCalledTimes(3);
        });

        it("draws a private page from a new address when it comes back from the Code view, even while the old one works", async () => {
            api.fetchArtifact.mockResolvedValue(openedPrivately("PASS1", 600_000, true));
            api.fetchArtifactCode.mockResolvedValue({
                version: { ...openedPrivately("PASS1", 600_000).version, url: null },
                content: "x",
            });
            mountWindow(3);
            await vi.waitFor(() => expect(srcOfFrame()).toBe("https://orbit.test/af/PASS1/3/index.html"));

            api.fetchArtifact.mockResolvedValue(openedPrivately("PASS2", 600_000, true));
            byTestId("artifactCode")?.click();
            await vi.waitFor(() => expect(byTestId("artifactCodeView")).not.toBeNull());
            // Going to the Code view asks for no address
            expect(api.fetchArtifact).toHaveBeenCalledTimes(1);
            byTestId("artifactCode")?.click();
            await vi.waitFor(() => expect(srcOfFrame()).toBe("https://orbit.test/af/PASS2/3/index.html"));
            expect(api.fetchArtifact).toHaveBeenCalledTimes(2);
            expect(api.fetchArtifact).toHaveBeenLastCalledWith(ID, { kind: "nearby", ref: "bubble" }, 3);
        });

        it("draws one that is not private from the address it has, back from the Code view", async () => {
            api.fetchArtifact.mockResolvedValue(shared("chat"));
            api.fetchArtifactCode.mockResolvedValue({ version: shared("chat").version, content: "x" });
            mountWindow(3);
            await vi.waitFor(() => expect(byTestId("artifactFrame")).not.toBeNull());
            const address = srcOfFrame();

            byTestId("artifactCode")?.click();
            await vi.waitFor(() => expect(byTestId("artifactCodeView")).not.toBeNull());
            byTestId("artifactCode")?.click();
            await vi.waitFor(() => expect(srcOfFrame()).toBe(address));
            expect(api.fetchArtifact).toHaveBeenCalledTimes(1);
        });

        it("asks for nothing more once the window is closed", async () => {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
            api.fetchArtifact.mockResolvedValue(openedPrivately("PASS1", 600_000, true));
            mountWindow(3);
            await vi.waitFor(() => expect(srcOfFrame()).toBe("https://orbit.test/af/PASS1/3/index.html"));
            component?.$destroy();
            component = undefined;
            await vi.advanceTimersByTimeAsync(3_600_000);
            expect(api.fetchArtifact).toHaveBeenCalledTimes(1);
        });
    });

    it("shows no Share button to someone who is not the owner", async () => {
        api.fetchArtifact.mockResolvedValue(opened(3, 3, "app", false));
        mountWindow(3);
        await vi.waitFor(() => expect(byTestId("artifactVersions")).not.toBeNull());
        expect(byTestId("artifactShare")).toBeNull();
    });

    it("says it is gone for a missing artifact, and offers another try only when the server cannot be reached", async () => {
        api.fetchArtifact.mockRejectedValue(new api.ArtifactRequestError(404, "not_found"));
        mountWindow(1);
        await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull());
        expect(document.querySelector('[role="alert"] button')).toBeNull();
        component?.$destroy();

        api.fetchArtifact.mockRejectedValueOnce(new api.ArtifactRequestError(0, "offline"));
        api.fetchArtifact.mockResolvedValueOnce(opened(1, 1));
        mountWindow(1);
        await vi.waitFor(() => expect(document.querySelector('[role="alert"] button')).not.toBeNull());
        document.querySelector<HTMLButtonElement>('[role="alert"] button')?.click();
        await vi.waitFor(() => expect(byTestId("artifactFrame")).not.toBeNull());
        expect(api.fetchArtifact).toHaveBeenCalledTimes(3);
    });
});
