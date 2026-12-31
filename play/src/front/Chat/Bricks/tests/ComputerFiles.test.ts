import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const game = vi.hoisted(() => ({
    getBrickComputerFiles: vi.fn<(brickId: string, path: string, cursor?: string | null) => Promise<unknown>>(),
    getBrickComputerFileTicket: vi.fn<(brickId: string, kind: string, path: string) => Promise<unknown>>(),
    warn: vi.fn<(message: string) => void>(),
}));
// The tests run Svelte's server build, where onMount does nothing; the screen reads on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: {
        getBrickComputerFiles: game.getBrickComputerFiles,
        getBrickComputerFileTicket: game.getBrickComputerFileTicket,
        brickComputerDownloadUrl: (brickId: string) =>
            `https://orbit.test/api/bricks/${brickId}/computer/files/download`,
    },
}));
vi.mock("../../../Enum/EnvironmentVariable", () => ({ UPLOADER_URL: "http://uploader.test" }));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import ComputerFilesScreen from "../Computer/ComputerFilesScreen.svelte";
import { downloadComputerFiles, FRAME_LIFE_MS } from "../Computer/BrickComputerFiles";

const BOT = "0b7c1d2e-1111-4222-8333-944455556666";
const ready = (over: Record<string, unknown> = {}) => ({
    state: "ready",
    savedAt: "2026-11-09T10:00:00.000Z",
    working: false,
    path: "",
    total: 3,
    nextCursor: null,
    cut: false,
    folders: [
        {
            name: "shop-website",
            path: "shop-website",
            files: 214,
            changedAt: new Date().toISOString(),
            newest: "a.js",
        },
        {
            name: "downloads",
            path: "downloads",
            files: 3,
            changedAt: "2026-11-01T10:00:00.000Z",
            newest: "visa.pdf",
        },
        {
            name: "receipts-2026",
            path: "receipts-2026",
            files: 40,
            changedAt: "2026-11-01T10:00:00.000Z",
            newest: "r.pdf",
        },
    ],
    files: [{ name: "notes.md", path: "notes.md", bytes: 2048, modifiedAt: "2026-11-09T10:00:00.000Z" }],
    ...over,
});

async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
        // eslint-disable-next-line no-await-in-loop
        await tick();
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
    }
    await tick();
}

describe("The files on a Brick's computer (item 55)", () => {
    let target: HTMLElement;
    let part: { $destroy: () => void } | undefined;
    let posted: { action: string; method: string; target: string; fields: [string, string][] }[];

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        posted = [];
        vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(function (this: HTMLFormElement) {
            posted.push({
                action: this.action,
                method: this.method,
                target: this.target,
                fields: [...this.querySelectorAll("input")].map((field) => [field.name, field.value]),
            });
        });
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        part?.$destroy();
        part = undefined;
        target.remove();
        document.querySelectorAll("iframe").forEach((frame) => frame.remove());
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    const byId = <T extends HTMLElement = HTMLElement>(id: string) => target.querySelector<T>(`[data-testid="${id}"]`);
    const all = (id: string) => [...target.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
    const text = () => target.textContent?.replace(/\s+/g, " ").trim() ?? "";
    const line = (element: Element | null | undefined) => element?.textContent?.replace(/\s+/g, " ").trim();

    async function open(folder = "", onOpen: (path: string) => void = () => undefined) {
        part = new ComputerFilesScreen({ target, props: { brickId: BOT, name: "Brick", folder, onOpen } });
        await settle();
    }

    it("shows folders with how much is in them, files with Download, and Download this folder", async () => {
        game.getBrickComputerFiles.mockResolvedValue(ready());
        const onOpen = vi.fn();
        await open("", onOpen);
        expect(all("computerFolderRow").map(line)).toEqual([
            "shop-website 214 files · changed today",
            "downloads 3 files · visa.pdf and 2 more",
            "receipts-2026 40 files",
        ]);
        expect(line(byId("computerFileRow"))).toContain("notes.md 9 Nov · 2 KB");
        expect(byId("computerFileDownload")?.getAttribute("aria-label")).toBe("Download notes.md");
        expect(text()).toContain("You can look and download here.");
        expect(text()).toContain("ask Brick in its chat");
        expect(text()).toContain(
            "Hidden files are left out, and so are sign-ins and keys we recognise. Check a file before you share it."
        );
        // Nothing here changes a file
        expect([...target.querySelectorAll("button")].map(line)).not.toContain("Delete");
        all("computerFolderRow")[1].click();
        expect(onOpen).toHaveBeenCalledWith("downloads");
    });

    it("downloads a file and a folder by a form to Orbit, never by an address that carries the ticket", async () => {
        game.getBrickComputerFiles.mockResolvedValue(ready({ path: "shop-website" }));
        game.getBrickComputerFileTicket.mockResolvedValue({ state: "ready", ticket: "the-ticket" });
        await open("shop-website");
        byId("computerFileDownload")?.click();
        await settle();
        byId("computerFolderDownload")?.click();
        await settle();
        expect(game.getBrickComputerFileTicket.mock.calls).toEqual([
            [BOT, "file", "notes.md"],
            [BOT, "folder", "shop-website"],
        ]);
        expect(posted).toHaveLength(2);
        expect(posted[0]).toEqual({
            action: `https://orbit.test/api/bricks/${BOT}/computer/files/download`,
            method: "post",
            target: expect.stringMatching(/^brick-computer-download-\d+$/),
            fields: [["ticket", "the-ticket"]],
        });
        // Each download has its own frame, so a second one does not stop the first
        const frames = [...document.querySelectorAll("iframe")];
        expect(frames.map((frame) => frame.name)).toEqual(posted.map((form) => form.target));
        expect(new Set(posted.map((form) => form.target)).size).toBe(2);
        expect(game.warn).not.toHaveBeenCalled();
    });

    it("keeps a download's frame for as long as Orbit may still answer, then takes it away", async () => {
        // The ticket's five minutes, then the ten Orbit may wait for the saved copy
        expect(FRAME_LIFE_MS).toBe(15 * 60_000);
        vi.useFakeTimers();
        game.getBrickComputerFileTicket.mockResolvedValue({ state: "ready", ticket: "t" });
        await downloadComputerFiles(BOT, "file", "notes.md", () => undefined);
        await vi.advanceTimersByTimeAsync(60_000);
        await downloadComputerFiles(BOT, "folder", "", () => undefined);
        await vi.advanceTimersByTimeAsync(FRAME_LIFE_MS - 60_001);
        expect(document.querySelectorAll("iframe")).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(1);
        expect(document.querySelectorAll("iframe")).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(document.querySelectorAll("iframe")).toHaveLength(0);
    });

    it("says so when Orbit gives no file after the download was asked for, also after the screen is closed", async () => {
        game.getBrickComputerFiles.mockResolvedValue(ready());
        game.getBrickComputerFileTicket.mockResolvedValue({ state: "ready", ticket: "t" });
        await open();
        byId("computerFileDownload")?.click();
        await settle();
        byId("computerFolderDownload")?.click();
        await settle();
        const [first, second] = [...document.querySelectorAll("iframe")];
        const holds = (frame: HTMLIFrameElement, href: () => string) =>
            Object.defineProperty(frame, "contentWindow", {
                configurable: true,
                get: () => ({
                    location: {
                        get href() {
                            return href();
                        },
                    },
                }),
            });
        // The frame's own empty page is not an answer
        holds(first, () => "about:blank");
        first.dispatchEvent(new Event("load"));
        expect(game.warn).not.toHaveBeenCalled();
        part?.$destroy();
        part = undefined;
        // Another site's page: it cannot be read
        holds(second, () => {
            throw new Error("cross-origin");
        });
        second.dispatchEvent(new Event("load"));
        second.dispatchEvent(new Event("load"));
        expect(game.warn.mock.calls).toEqual([["Couldn't download that. Try again."]]);
        expect(second.isConnected).toBe(false);
        expect(first.isConnected).toBe(true);
    });

    it("says so when a download cannot be started", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        game.getBrickComputerFiles.mockResolvedValue(ready());
        game.getBrickComputerFileTicket.mockRejectedValue(new Error("File not found"));
        await open();
        byId("computerFileDownload")?.click();
        await settle();
        expect(game.warn).toHaveBeenCalledWith("Couldn't download that. Try again.");
        expect(posted).toHaveLength(0);
    });

    it("waits for a saved copy that is still being read, for the list and for a download", async () => {
        vi.useFakeTimers();
        game.getBrickComputerFiles.mockResolvedValueOnce({ state: "preparing" }).mockResolvedValue(ready());
        part = new ComputerFilesScreen({
            target,
            props: { brickId: BOT, name: "Brick", folder: "", onOpen: () => undefined },
        });
        await vi.advanceTimersByTimeAsync(0);
        await tick();
        expect(text()).toContain("Getting the saved copy ready.");
        await vi.advanceTimersByTimeAsync(3000);
        await tick();
        expect(all("computerFolderRow")).toHaveLength(3);

        game.getBrickComputerFileTicket
            .mockResolvedValueOnce({ state: "preparing" })
            .mockResolvedValue({ state: "ready", ticket: "t" });
        const started = downloadComputerFiles(BOT, "folder", "", () => undefined);
        await vi.advanceTimersByTimeAsync(3000);
        expect(await started).toBe(true);
        expect(posted).toHaveLength(1);
    });

    it("gives up on a download when Orbit keeps saying it is not ready", async () => {
        vi.useFakeTimers();
        game.getBrickComputerFileTicket.mockResolvedValue({ state: "preparing" });
        const started = downloadComputerFiles(BOT, "folder", "", () => undefined);
        await vi.advanceTimersByTimeAsync(11 * 60_000);
        expect(await started).toBe(false);
        expect(game.getBrickComputerFileTicket.mock.calls.length).toBe(200);
        expect(posted).toHaveLength(0);
    });

    it.each([
        [{ state: "none" }, "", "Nothing is saved from its computer yet."],
        [{ state: "ready", folders: [], files: [], savedAt: "2026-11-09T10:00:00.000Z" }, "", "No files here yet."],
        [{ nonsense: true }, "", "Couldn't read its files."],
    ])("says plainly what there is for %j", async (answer, folder, words) => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        game.getBrickComputerFiles.mockResolvedValue(answer);
        await open(folder);
        expect(text()).toContain(words);
        expect(byId("computerFolderDownload")).toBeNull();
    });

    it("offers the way home from a folder that is gone, and another try at home when the read fails", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        game.getBrickComputerFiles.mockRejectedValue(Object.assign(new Error("Folder not found"), { status: 404 }));
        const onOpen = vi.fn();
        await open("old", onOpen);
        expect(text()).toContain("This folder isn't there any more.");
        byId("computerFilesHome")?.click();
        expect(onOpen).toHaveBeenCalledWith("");
        part?.$destroy();
        await open("");
        expect(text()).toContain("Couldn't read its files.");
        game.getBrickComputerFiles.mockResolvedValue(ready());
        byId("computerFilesRetry")?.click();
        await settle();
        expect(all("computerFolderRow")).toHaveLength(3);
    });

    it("says the copy's date while the computer works, and that a very long list is cut", async () => {
        game.getBrickComputerFiles.mockResolvedValue(ready({ working: true, cut: true }));
        await open();
        expect(line(byId("computerFilesWorking"))).toContain("These are its files as last saved, 9 Nov");
        expect(text()).toContain("There are too many files to list.");
    });

    it("goes on by page, and starts the folder over when a newer copy came between", async () => {
        const more = (name: string, over: Record<string, unknown> = {}) =>
            ready({
                folders: [],
                files: [{ name, path: name, bytes: 1, modifiedAt: "2026-11-09T10:00:00.000Z" }],
                ...over,
            });
        game.getBrickComputerFiles
            .mockResolvedValueOnce(more("a.txt", { nextCursor: "200" }))
            .mockResolvedValueOnce(more("b.txt", { nextCursor: "400" }))
            .mockResolvedValueOnce(more("z.txt", { savedAt: "2026-11-10T10:00:00.000Z" }))
            .mockResolvedValue(more("new.txt", { savedAt: "2026-11-10T10:00:00.000Z" }));
        await open();
        byId("computerFilesMore")?.click();
        await settle();
        expect(all("computerFileRow")).toHaveLength(2);
        expect(game.getBrickComputerFiles).toHaveBeenLastCalledWith(BOT, "", "200");
        byId("computerFilesMore")?.click();
        await settle();
        expect(all("computerFileRow").map(line)).toEqual([expect.stringContaining("new.txt")]);
        expect(byId("computerFilesMore")).toBeNull();
    });
});
