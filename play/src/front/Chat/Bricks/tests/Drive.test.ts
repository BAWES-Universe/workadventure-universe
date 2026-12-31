import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const game = vi.hoisted(() => ({
    getBrickFiles: vi.fn<(brickId: string) => Promise<unknown>>(),
    getBrickFilesPage:
        vi.fn<
            (
                brickId: string,
                page: { section: "made" | "sent"; cursor?: string | null; search?: string }
            ) => Promise<unknown>
        >(),
    deleteBrickFile: vi.fn<(brickId: string, fileId: string) => Promise<unknown>>(),
    getBrickComputerFiles: vi.fn<(brickId: string, path: string, cursor?: string | null) => Promise<unknown>>(),
    getDrive: vi.fn<(words?: string) => Promise<unknown>>(),
    getDriveClearable: vi.fn<() => Promise<unknown>>(),
    clearDrive: vi.fn<(what: unknown) => Promise<unknown>>(),
    getDeletedFiles: vi.fn<() => Promise<unknown>>(),
    changeDeletedFile: vi.fn<(action: string, id: string) => Promise<unknown>>(),
    askMoreDriveSpace: vi.fn<() => Promise<unknown>>(),
    warn: vi.fn<(message: string) => void>(),
    openYourArtifacts: vi.fn<() => void>(),
    openFile: vi.fn<(name: string, href: string, sentByMe: boolean, brickName: string) => void>(),
    openDriveItem: vi.fn<(item: unknown, brickName: string) => boolean>(),
    zip: vi.fn<(source: unknown) => Promise<{ added: number; missed: number; complete: boolean } | undefined>>(),
}));
// The tests run Svelte's server build, where onMount does nothing; the screens read on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: {
        getBrickFiles: game.getBrickFiles,
        getBrickFilesPage: game.getBrickFilesPage,
        deleteBrickFile: game.deleteBrickFile,
        getBrickComputerFiles: game.getBrickComputerFiles,
        getDrive: game.getDrive,
        getDriveClearable: game.getDriveClearable,
        clearDrive: game.clearDrive,
        getDeletedFiles: game.getDeletedFiles,
        changeDeletedFile: game.changeDeletedFile,
        askMoreDriveSpace: game.askMoreDriveSpace,
    },
}));
vi.mock("../MyBricksStore", () => ({
    myBricksStore: {
        subscribe: (run: (value: unknown) => void) => {
            run([{ id: "0b7c1d2e-1111-4222-8333-944455556666", name: "Brick", characterTextureId: null }]);
            return () => undefined;
        },
    },
}));
vi.mock("../BrickFiles", async (original) => ({
    ...(await original<Record<string, unknown>>()),
    downloadEverything: game.zip,
}));
vi.mock("../../../FileViewer/preview/preview", async (original) => ({
    ...(await original<Record<string, unknown>>()),
    queuePreview: () => Promise.resolve({}),
}));
vi.mock("../Drive/driveOpen", () => ({ openFile: game.openFile, openDriveItem: game.openDriveItem }));
vi.mock("../../../Enum/EnvironmentVariable", () => ({ UPLOADER_URL: "http://uploader.test" }));
vi.mock("../BrickLookPicture", () => ({ brickPicture: () => ({ subscribe: () => () => undefined }) }));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));
vi.mock("../../../Artifacts/openYourArtifacts", () => ({ openYourArtifacts: game.openYourArtifacts }));

import { get } from "svelte/store";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { previewLink } from "../BrickFiles";
import { clearableBytes, driveView } from "../Drive/Drive";
import DriveBrick from "../Drive/DriveBrick.svelte";
import DriveDeleted from "../Drive/DriveDeleted.svelte";
import DriveFree from "../Drive/DriveFree.svelte";
import DriveHome from "../Drive/DriveHome.svelte";

const BOT = "0b7c1d2e-1111-4222-8333-944455556666";
const file = (over: Record<string, unknown> = {}) => ({
    id: "f1",
    name: "visa-receipt.pdf",
    kind: "file",
    sizeBytes: 212 * 1024,
    at: "2026-11-10T08:00:00.000Z",
    audience: "you",
    store: { bucket: "user-refs", fileId: "8d1c1c5e-0d6e-4a3c-9a6b-3f0d6f0e1111.pdf" },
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

describe("The Drive (approved items 28 and 36)", () => {
    let target: HTMLElement;
    let part: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        game.getBrickComputerFiles.mockResolvedValue({ state: "none" });
        driveView.set({ screen: "home" });
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        part?.$destroy();
        part = undefined;
        target.remove();
    });

    const byId = <T extends HTMLElement = HTMLElement>(id: string) => target.querySelector<T>(`[data-testid="${id}"]`);
    const all = (id: string) => [...target.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
    const text = () => target.textContent?.replace(/\s+/g, " ").trim() ?? "";
    const rowsText = (id: string) => all(id).map((row) => row.textContent?.replace(/\s+/g, " ").trim());
    const menuOf = async (row: HTMLElement) => {
        row.querySelector<HTMLElement>('[data-testid="driveTileMore"]')?.click();
        await tick();
    };
    const deleteRow = async (row: HTMLElement) => {
        await menuOf(row);
        row.querySelector<HTMLElement>('[data-testid="filesDelete"]')?.click();
        await settle();
    };

    describe("One Brick's files", () => {
        const answer = (over: Record<string, unknown> = {}) => ({
            made: {
                files: [file(), file({ id: "f3", name: "bakery-spending-2026.xlsx", sizeBytes: 48 * 1024 })],
                total: 6,
                artifacts: 4,
                fileTotal: 2,
                nextCursor: null,
            },
            sent: {
                files: [
                    file({ id: "f2", name: "passport-and-ticket.pdf", sizeBytes: 1.4 * 1024 * 1024, audience: "you" }),
                ],
                total: 1,
                nextCursor: null,
            },
            computer: null,
            count: 3,
            bytes: 1.5 * 1024 * 1024,
            ...over,
        });
        async function openGroup() {
            part = new DriveBrick({ target, props: { botId: BOT, name: "Brick" } });
            await settle();
        }

        it("shows what it made and what was sent to it as tiles, saying who each came from", async () => {
            game.getBrickFiles.mockResolvedValue(answer());
            await openGroup();
            expect(game.getBrickFiles).toHaveBeenCalledWith(BOT);
            expect(rowsText("filesMadeRow")).toEqual([
                "visa-receipt.pdf PDF · Brick, 10 Nov. 212 KB",
                "bakery-spending-2026.xlsx Spreadsheet · Brick, 10 Nov. 48 KB",
            ]);
            expect(rowsText("filesSentRow")).toEqual(["passport-and-ticket.pdf PDF · You sent it, 10 Nov. 1.4 MB"]);
            expect(byId("filesAllMade")?.textContent).toContain("4 artifacts it made");
            expect(byId("filesDownloadAll")?.textContent).toContain("Download all files from chats");
            byId("filesAllMade")?.click();
            expect(game.openYourArtifacts).toHaveBeenCalledTimes(1);
            all("filesSentRow")[0].querySelector<HTMLElement>("button")?.click();
            expect(game.openFile).toHaveBeenCalledWith(
                "passport-and-ticket.pdf",
                expect.stringContaining("http://uploader.test/chat-file/user-refs/"),
                true,
                "Brick"
            );
        });

        it("offers one sent file to download on its own row, as a made file has", async () => {
            game.getBrickFiles.mockResolvedValue(answer());
            await openGroup();
            await menuOf(all("filesSentRow")[0]);
            expect(all("filesDownload")).toHaveLength(1);
            expect(all("filesDelete")).toHaveLength(1);
        });

        it("says so when the zip is missing some of the files, and when it is whole stays quiet", async () => {
            game.getBrickFiles.mockResolvedValue(answer());
            await openGroup();
            game.zip.mockResolvedValueOnce({ added: 2, missed: 1, complete: true });
            byId("filesDownloadAll")?.click();
            await settle();
            expect(game.warn).toHaveBeenCalledWith(
                "Some files couldn't be added to the download. Try again to get them.",
                expect.objectContaining({ title: "Some files are missing", stays: true })
            );
            game.warn.mockClear();
            game.zip.mockResolvedValueOnce({ added: 3, missed: 0, complete: true });
            byId("filesDownloadAll")?.click();
            await settle();
            expect(game.warn).not.toHaveBeenCalled();
            // The list stopped coming part of the way: the zip is not the whole of it, and that is said apart
            game.zip.mockResolvedValueOnce({ added: 3, missed: 0, complete: false });
            byId("filesDownloadAll")?.click();
            await settle();
            expect(game.warn).toHaveBeenCalledWith(
                "Couldn't read the whole list of files, so the download is missing some. Try again to get all of them.",
                expect.objectContaining({ title: "Some files are missing", stays: true })
            );
        });

        it("says a file sent in a nearby chat was sent in a nearby chat", async () => {
            game.getBrickFiles.mockResolvedValue(
                answer({ sent: { files: [file({ id: "f2", name: "plan.pdf", audience: "chat" })], total: 1 } })
            );
            await openGroup();
            expect(rowsText("filesSentRow")[0]).toContain("sent in a nearby chat");
        });

        it("deletes a file the person sent into Deleted files, and offers no delete for what it made", async () => {
            game.getBrickFiles.mockResolvedValue(answer());
            game.deleteBrickFile.mockResolvedValue({ deleted: true, keptDays: 30 });
            await openGroup();
            await menuOf(all("filesMadeRow")[0]);
            expect(byId("filesDelete")).toBeNull();
            await deleteRow(all("filesSentRow")[0]);
            expect(game.deleteBrickFile).toHaveBeenCalledWith(BOT, "f2");
            expect(all("filesSentRow")).toHaveLength(0);
            expect(byId("driveDeletedNote")?.textContent).toContain(
                "It stays in Deleted files for 30 days, and its link in chat works until then."
            );
            byId("driveDeletedNote")?.querySelector("button")?.click();
            expect(get(driveView)).toEqual({ screen: "deleted" });
        });

        it("promises nothing about Deleted files when Orbit does not say it kept the file", async () => {
            game.getBrickFiles.mockResolvedValue(answer());
            game.deleteBrickFile.mockResolvedValue({ deleted: true });
            await openGroup();
            await deleteRow(all("filesSentRow")[0]);
            expect(all("filesSentRow")).toHaveLength(0);
            expect(byId("driveDeletedNote")).toBeNull();
        });

        it("says so, and keeps the file, when Orbit refuses", async () => {
            game.getBrickFiles.mockResolvedValue(answer());
            game.deleteBrickFile.mockRejectedValue(new Error("offline"));
            await openGroup();
            await deleteRow(all("filesSentRow")[0]);
            expect(game.warn).toHaveBeenCalledWith("Couldn't delete the file. Try again.");
            expect(all("filesSentRow")).toHaveLength(1);
        });

        it("is plain when nothing is there yet, and offers no download of nothing", async () => {
            game.getBrickFiles.mockResolvedValue({
                made: { files: [], total: 0, artifacts: 0, fileTotal: 0, nextCursor: null },
                sent: { files: [], total: 0, nextCursor: null },
                computer: null,
                count: 0,
                bytes: 0,
            });
            await openGroup();
            expect(byId("filesNone")?.textContent).toContain("Nothing made for you yet");
            expect(byId("filesDownloadAll")).toBeNull();
            expect(byId("filesAllMade")).toBeNull();
        });

        it("shows nothing about a computer until it has one", async () => {
            game.getBrickFiles.mockResolvedValue(answer());
            await openGroup();
            expect(byId("driveComputer")).toBeNull();
            expect(game.getBrickComputerFiles).not.toHaveBeenCalled();
        });

        it("with the computer off, offers the last saved copy with its date and never offers to turn it on", async () => {
            game.getBrickFiles.mockResolvedValue(
                answer({
                    computer: { state: "off", files: 9, bytes: 1.2 * 1024 ** 3, savedAt: "2026-11-09T10:00:00.000Z" },
                })
            );
            await openGroup();
            expect(byId("driveComputer")?.textContent).toContain("Last saved copy · 9 Nov · 1.2 GB");
            expect(text()).toContain("Looking here never turns the computer on.");
            expect(byId("filesLastCopyDownload")?.textContent).toContain("Download all");
            expect(game.getBrickComputerFiles).not.toHaveBeenCalled();
        });

        it("with the computer on, shows its folders and opens them in the Drive", async () => {
            game.getBrickFiles.mockResolvedValue(
                answer({ computer: { state: "on", files: 9, bytes: 1.2 * 1024 ** 3, savedAt: null } })
            );
            game.getBrickComputerFiles.mockResolvedValue({
                state: "ready",
                folders: [
                    { name: "shop-website", path: "shop-website", files: 214, changedAt: "2026-11-09T10:00:00.000Z" },
                ],
                files: [{ name: "notes.txt", path: "notes.txt", bytes: 3 }],
                savedAt: "2026-11-09T10:00:00.000Z",
            });
            await openGroup();
            expect(byId("driveComputer")?.textContent).toContain("1.2 GB on its computer");
            expect(rowsText("driveComputerFolder")).toEqual(["shop-website 214 files, changed 9 Nov"]);
            byId("driveComputerFolder")?.click();
            expect(get(driveView)).toEqual({ screen: "computer", botId: BOT, path: "shop-website" });
            byId("filesBrowse")?.click();
            expect(get(driveView)).toEqual({ screen: "computer", botId: BOT, path: "" });
        });

        it("retries a failed computer folder without reloading the chat files", async () => {
            game.getBrickFiles.mockResolvedValue(
                answer({ computer: { state: "on", files: 1, bytes: 1024, savedAt: null } })
            );
            game.getBrickComputerFiles.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({
                state: "ready",
                folders: [{ name: "plans", path: "plans", files: 1 }],
                files: [],
            });
            await openGroup();
            expect(text()).toContain("Couldn't read its files.");
            expect(byId("driveComputerRetry")?.textContent).toContain("Try again");
            byId("driveComputerRetry")?.click();
            await settle();
            expect(byId("driveComputerRetry")).toBeNull();
            expect(byId("driveComputerFolder")?.textContent).toContain("plans");
            expect(game.getBrickComputerFiles).toHaveBeenCalledTimes(2);
            expect(game.getBrickFiles).toHaveBeenCalledTimes(1);
        });

        it("offers to browse when the first page holds only folders and there is more", async () => {
            game.getBrickFiles.mockResolvedValue(
                answer({ computer: { state: "on", files: 9, bytes: 1024, savedAt: null } })
            );
            game.getBrickComputerFiles.mockResolvedValue({
                state: "ready",
                folders: [{ name: "a", path: "a", files: 1, changedAt: "2026-11-09T10:00:00.000Z" }],
                files: [],
                nextCursor: "next",
                savedAt: "2026-11-09T10:00:00.000Z",
            });
            await openGroup();
            byId("filesBrowse")?.click();
            expect(get(driveView)).toEqual({ screen: "computer", botId: BOT, path: "" });
        });

        describe("more than the first look", () => {
            const sentFile = (n: number) => file({ id: `s${n}`, name: `sent-${n}.pdf`, sizeBytes: 10 });
            const sentPage = (from: number, to: number) =>
                Array.from({ length: to - from + 1 }, (_, index) => sentFile(from + index));
            const longAnswer = () =>
                answer({
                    made: {
                        files: [file({ id: "m1", name: "made-1.pdf" }), file({ id: "m2", name: "made-2.pdf" })],
                        total: 8,
                        artifacts: 1,
                        fileTotal: 7,
                        nextCursor: "made-next",
                    },
                    sent: { files: sentPage(1, 50), total: 130, nextCursor: "sent-next" },
                    count: 137,
                    bytes: 1370,
                });
            const typeInSearch = async (words: string) => {
                const input = byId<HTMLInputElement>("filesSearchInput");
                if (!input) throw new Error("no search");
                input.value = words;
                input.dispatchEvent(new Event("input", { bubbles: true }));
                // The search goes out when typing pauses
                await new Promise<void>((resolve) => {
                    setTimeout(resolve, 400);
                });
                await settle();
            };

            it("offers a download only after both lists answer for the current search", async () => {
                game.getBrickFiles.mockResolvedValue(longAnswer());
                let finish!: () => void;
                const wait = new Promise<void>((resolve) => {
                    finish = resolve;
                });
                game.getBrickFilesPage.mockImplementation(async (_id, asked) => {
                    if (asked.section === "sent") await wait;
                    return { section: asked.section, files: [sentFile(1)], total: 1, nextCursor: null };
                });
                await openGroup();
                const pending = typeInSearch("sent-1");
                await tick();
                expect(byId("filesDownloadAll")).toBeNull();
                await pending;
                expect(byId("filesSearching")).not.toBeNull();
                expect(byId("filesDownloadAll")).toBeNull();
                finish();
                await settle();
                expect(byId("filesDownloadAll")).not.toBeNull();
                expect(byId("filesSearching")).toBeNull();
            });

            it("offers the rest of a long list on a button, with how many more there are, and adds the next page below", async () => {
                game.getBrickFiles.mockResolvedValue(longAnswer());
                await openGroup();
                expect(all("filesSentRow")).toHaveLength(50);
                expect(byId("filesMoreMade")?.textContent).toContain("Show older files");
                expect(byId("filesMoreMade")?.textContent).toContain("85 more");
                game.getBrickFilesPage.mockImplementationOnce(() =>
                    Promise.resolve({ section: "made", files: [], total: 7, nextCursor: null })
                );
                game.getBrickFilesPage.mockResolvedValueOnce({
                    section: "sent",
                    files: sentPage(51, 100),
                    total: 130,
                    nextCursor: "sent-last",
                });
                byId("filesMoreMadeButton")?.click();
                await settle();
                expect(game.getBrickFilesPage).toHaveBeenCalledWith(BOT, {
                    section: "sent",
                    cursor: "sent-next",
                    search: undefined,
                });
                expect(all("filesSentRow")).toHaveLength(100);
                expect(byId("filesMoreMade")?.textContent).toContain("30 more");
                game.getBrickFilesPage.mockResolvedValueOnce({
                    section: "sent",
                    files: sentPage(101, 130),
                    total: 130,
                    nextCursor: null,
                });
                byId("filesMoreMadeButton")?.click();
                await settle();
                expect(all("filesSentRow")).toHaveLength(130);
                expect(byId("filesMoreMade")).toBeNull();
                expect(text()).toContain("sent-130.pdf");
            });

            it("takes the end of a list from Orbit's next place, not from counting, so a file left out never keeps the button", async () => {
                game.getBrickFiles.mockResolvedValue(
                    answer({
                        sent: { files: sentPage(1, 50), total: 52, nextCursor: "sent-next" },
                        count: 54,
                    })
                );
                // The last page holds one whole file and one that is not whole (left out), and Orbit says it is the last
                game.getBrickFilesPage.mockResolvedValueOnce({
                    section: "sent",
                    files: [sentFile(51), file({ id: "" })],
                    total: 52,
                    nextCursor: null,
                });
                await openGroup();
                byId("filesMoreMadeButton")?.click();
                await settle();
                expect(all("filesSentRow")).toHaveLength(51);
                expect(byId("filesMoreMade")).toBeNull();
            });

            it("keeps a search list and its Show older files button when its loaded rows were deleted, without the none notes", async () => {
                game.getBrickFiles.mockResolvedValue(longAnswer());
                game.deleteBrickFile.mockResolvedValue({ deleted: true });
                game.getBrickFilesPage.mockImplementation((_id, asked) =>
                    Promise.resolve(
                        asked.section === "made"
                            ? { section: "made", files: [], total: 0, nextCursor: null }
                            : { section: "sent", files: [sentFile(120)], total: 3, nextCursor: "found-next" }
                    )
                );
                await openGroup();
                await typeInSearch("sent-1");
                await deleteRow(all("filesSentRow")[0]);
                expect(all("filesSentRow")).toHaveLength(0);
                expect(byId("filesMoreMadeButton")).not.toBeNull();
                expect(byId("filesNone")).toBeNull();
            });

            it("shows more of what it made without leaving the list, and keeps the artifacts one tap away apart", async () => {
                game.getBrickFiles.mockResolvedValue(longAnswer());
                await openGroup();
                game.getBrickFilesPage.mockImplementation((_id, asked) =>
                    Promise.resolve(
                        asked.section === "made"
                            ? {
                                  section: "made",
                                  files: [file({ id: "m3", name: "made-3.pdf" })],
                                  total: 7,
                                  nextCursor: "made-last",
                              }
                            : { section: "sent", files: [], total: 130, nextCursor: null }
                    )
                );
                byId("filesMoreMadeButton")?.click();
                await settle();
                expect(rowsText("filesMadeRow")).toHaveLength(3);
                expect(byId("filesMoreMade")?.textContent).toContain("4 more");
                expect(byId("filesAllMade")?.textContent).toContain("1 artifact it made");
                byId("filesAllMade")?.click();
                expect(game.openYourArtifacts).toHaveBeenCalledTimes(1);
            });

            it("says so, and keeps the button, when more could not be read", async () => {
                game.getBrickFiles.mockResolvedValue(longAnswer());
                game.getBrickFilesPage.mockRejectedValue(new Error("offline"));
                await openGroup();
                byId("filesMoreMadeButton")?.click();
                await settle();
                expect(game.warn).toHaveBeenCalledWith("Couldn't read more files. Try again.");
                expect(all("filesSentRow")).toHaveLength(50);
                expect(byId("filesMoreMadeButton")).not.toBeNull();
            });

            it("offers a search only once a list is longer than what it shows", async () => {
                game.getBrickFiles.mockResolvedValue(answer());
                await openGroup();
                expect(byId("filesSearch")).toBeNull();
                part?.$destroy();
                target.innerHTML = "";
                game.getBrickFiles.mockResolvedValue(longAnswer());
                await openGroup();
                expect(byId("filesSearch")).not.toBeNull();
            });

            it("searches every file by name, not only the ones shown, and says how many it found", async () => {
                game.getBrickFiles.mockResolvedValue(longAnswer());
                game.getBrickFilesPage.mockImplementation((_id, asked) =>
                    Promise.resolve(
                        asked.section === "made"
                            ? { section: "made", files: [], total: 0, nextCursor: null }
                            : { section: "sent", files: [sentFile(120)], total: 1, nextCursor: null }
                    )
                );
                await openGroup();
                await typeInSearch("sent-120");
                expect(game.getBrickFilesPage).toHaveBeenCalledWith(BOT, { section: "sent", search: "sent-120" });
                expect(rowsText("filesSentRow")).toEqual([expect.stringContaining("sent-120.pdf")]);
                expect(byId("filesFound")?.textContent).toContain("1 file named like “sent-120”");
                // What it made has nothing under these words, so that list is not shown empty
                expect(all("filesMadeRow")).toHaveLength(0);
                expect(byId("filesNone")).toBeNull();
                expect(byId("filesAllMade")).toBeNull();
                // Nothing here is the computer's or the whole of the Brick's: the download is of what was found
                expect(byId("filesDownloadAll")?.textContent).toContain("Download the 1 found");
                // Clearing it brings back the newest
                await typeInSearch("");
                expect(all("filesSentRow")).toHaveLength(50);
                expect(byId("filesDownloadAll")?.textContent).toContain("Download all files from chats");
            });

            it("says so when nothing is named like the words, and when the search could not be made", async () => {
                game.getBrickFiles.mockResolvedValue(longAnswer());
                game.getBrickFilesPage.mockImplementation((_id, asked) =>
                    Promise.resolve({ section: asked.section, files: [], total: 0, nextCursor: null })
                );
                await openGroup();
                await typeInSearch("zzz");
                expect(byId("filesFound")?.textContent).toContain("No file is named like “zzz”.");
                expect(byId("filesDownloadAll")).toBeNull();
                game.getBrickFilesPage.mockRejectedValue(new Error("offline"));
                await typeInSearch("yyy");
                expect(text()).toContain("Couldn't search. Try again.");
                expect(all("filesSentRow")).toHaveLength(0);
                game.getBrickFilesPage.mockImplementation((_id, asked) =>
                    Promise.resolve({ section: asked.section, files: [], total: 0, nextCursor: null })
                );
                byId("filesSearchRetry")?.click();
                await settle();
                expect(byId("filesFound")?.textContent).toContain("No file is named like “yyy”.");
            });

            it("downloads every file of both lists, a page at a time, and not only the ones shown", async () => {
                game.getBrickFiles.mockResolvedValue(longAnswer());
                game.getBrickFilesPage.mockImplementation((_id, asked) => {
                    if (asked.section === "made")
                        return Promise.resolve({
                            section: "made",
                            files: [file({ id: "m1" })],
                            total: 1,
                            nextCursor: null,
                        });
                    return Promise.resolve(
                        asked.cursor
                            ? { section: "sent", files: sentPage(51, 130), total: 130, nextCursor: null }
                            : { section: "sent", files: sentPage(1, 50), total: 130, nextCursor: "p2" }
                    );
                });
                const read: string[] = [];
                game.zip.mockImplementation(async (source) => {
                    for await (const files of source as AsyncIterable<{ id: string }[]>)
                        read.push(...files.map((one) => one.id));
                    return { added: read.length, missed: 0, complete: true };
                });
                await openGroup();
                expect(byId("filesDownloadAll")?.textContent).toContain("Download all files from chats");
                byId("filesDownloadAll")?.click();
                await settle();
                expect(read).toHaveLength(1 + 130);
                expect(read[0]).toBe("m1");
                expect(read[130]).toBe("s130");
                expect(game.warn).not.toHaveBeenCalled();
            });

            it("says the download is missing files when the list stopped coming", async () => {
                game.getBrickFiles.mockResolvedValue(longAnswer());
                game.getBrickFilesPage.mockRejectedValue(new Error("offline"));
                game.zip.mockImplementation(async (source) => {
                    try {
                        for await (const files of source as AsyncIterable<unknown[]>) void files;
                    } catch {
                        return { added: 4, missed: 0, complete: false };
                    }
                    return { added: 4, missed: 0, complete: true };
                });
                await openGroup();
                byId("filesDownloadAll")?.click();
                await settle();
                expect(game.warn).toHaveBeenCalledWith(
                    "Couldn't read the whole list of files, so the download is missing some. Try again to get all of them.",
                    expect.objectContaining({ title: "Some files are missing", stays: true })
                );
            });
        });

        it("says when it could not read the files, and reads again on Try again", async () => {
            game.getBrickFiles.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(answer());
            await openGroup();
            expect(text()).toContain("Couldn't read the files. Try again.");
            byId("filesRetry")?.click();
            await settle();
            expect(all("filesMadeRow")).toHaveLength(2);
        });
    });

    describe("its first screen", () => {
        const overview = (over: Record<string, unknown> = {}) => ({
            used: 6 * 1024 ** 3,
            limit: null,
            asked: false,
            parts: { projects: 3 * 1024 ** 3, media: 2 * 1024 ** 3, documents: 1024 ** 3, other: 0 },
            bricks: [{ id: BOT, name: "Scout", bytes: 3 * 1024 ** 3 }],
            recent: [
                {
                    type: "file",
                    id: "r1",
                    botId: BOT,
                    name: "supplier-contract.pdf",
                    sizeBytes: 1.4 * 1024 * 1024,
                    at: "2026-11-10T08:00:00.000Z",
                    from: "you",
                    store: { bucket: "user-refs", fileId: "a.pdf" },
                },
                { type: "page", id: "p1", botId: BOT, name: "open-day-page", at: "2026-11-09T08:00:00.000Z" },
                { type: "folder", botId: BOT, name: "shop-website", files: 214, at: "2026-11-08T08:00:00.000Z" },
            ],
            ...over,
        });
        const clearable = {
            trash: { bytes: 1024 ** 3, count: 2 },
            copies: { bytes: 0, count: 0 },
            leftovers: { bytes: 0, looking: false, bricks: [] },
        };
        async function openHome(over: Record<string, unknown> = {}) {
            game.getDrive.mockResolvedValue(overview(over));
            game.getDriveClearable.mockResolvedValue(clearable);
            part = new DriveHome({ target, props: {} });
            await settle();
        }

        it("shows no limit and nothing to get more of until there is one", async () => {
            await openHome();
            expect(byId("driveStorage")?.textContent).toContain("6 GB");
            expect(byId("driveStorage")?.textContent).not.toContain("of ");
            expect(byId("driveGetMore")).toBeNull();
            expect(byId("driveSafe")?.textContent).toContain("1 GB looks safe to clear");
            expect(rowsText("driveFolder")).toEqual(["Scout 3 GB"]);
            expect(rowsText("driveRecent")).toEqual([
                "supplier-contract.pdf PDF · You sent it, 10 Nov. 1.4 MB",
                "open-day-page Scout, 9 Nov. Page",
                "shop-website Scout, 8 Nov. 214 files",
            ]);
        });

        it("with a limit, says it, and Get more sends one request", async () => {
            game.askMoreDriveSpace.mockResolvedValue({ asked: true });
            await openHome({ limit: 10 * 1024 ** 3 });
            expect(byId("driveStorage")?.textContent).toContain("of 10 GB used");
            byId("driveGetMore")?.click();
            await settle();
            expect(game.askMoreDriveSpace).toHaveBeenCalledTimes(1);
            expect(byId("driveGetMore")).toBeNull();
            expect(byId("driveAsked")).not.toBeNull();
        });

        it("says a full Drive deletes nothing", async () => {
            await openHome({ limit: 6 * 1024 ** 3 });
            expect(byId("driveFull")?.textContent).toContain("Nothing is deleted");
        });

        it("goes to a Brick's folder and to Free up space", async () => {
            await openHome();
            byId("driveFolder")?.click();
            expect(get(driveView)).toEqual({ screen: "brick", botId: BOT });
            byId("driveFreeUp")?.click();
            expect(get(driveView)).toEqual({ screen: "free" });
        });

        it("says so when the Drive could not be read, never showing it as empty", async () => {
            game.getDrive.mockRejectedValue(new Error("offline"));
            game.getDriveClearable.mockRejectedValue(new Error("offline"));
            part = new DriveHome({ target, props: {} });
            await settle();
            expect(byId("driveFailed")).not.toBeNull();
            expect(byId("driveStorage")).toBeNull();
            expect(byId("driveEmpty")).toBeNull();
        });
    });

    describe("Free up space", () => {
        const found = {
            trash: { bytes: 940 * 1024 * 1024, count: 3 },
            copies: { bytes: 240 * 1024 * 1024, count: 18 },
            leftovers: { bytes: 620 * 1024 * 1024, looking: false, bricks: [{ id: BOT, name: "Scout" }] },
        };

        it("counts copies only if Deleted files can be emptied in the same step", () => {
            expect(clearableBytes(found)).toBe(found.trash.bytes + found.copies.bytes + found.leftovers.bytes);
            expect(clearableBytes({ ...found, trash: { count: 0, bytes: 0 } })).toBe(found.leftovers.bytes);
        });

        it("clears only what is ticked, and says when the leftovers go", async () => {
            game.getDriveClearable.mockResolvedValue(found);
            game.clearDrive.mockResolvedValue({ cleared: true, waiting: ["Scout"] });
            part = new DriveFree({ target, props: {} });
            await settle();
            expect(byId("driveClear")?.textContent).toContain("Clear 1.8 GB");
            expect(byId("driveFreeRow-leftovers")?.textContent).toContain("Scout makes these again when needed");
            expect(byId("driveFreeRow-copies")?.textContent).toContain("18 copies");
            byId("driveFreeRow-copies")?.querySelector("input")?.click();
            await tick();
            expect(byId("driveClear")?.textContent).toContain("Clear 1.5 GB");
            // Deleted files cannot come back after this, so the first tap only asks again
            byId("driveClear")?.click();
            await settle();
            expect(game.clearDrive).not.toHaveBeenCalled();
            expect(byId("driveClear")?.textContent).toContain("Tap again to clear 1.5 GB for good");
            // The second half of a double tap is not the second tap
            byId("driveClear")?.click();
            await settle();
            expect(game.clearDrive).not.toHaveBeenCalled();
            const later = Date.now() + 600;
            const clock = vi.spyOn(Date, "now").mockReturnValue(later);
            byId("driveClear")?.click();
            clock.mockRestore();
            await settle();
            expect(game.clearDrive).toHaveBeenCalledWith({ trash: true, leftovers: true, copies: false });
            expect(byId("driveWaiting")?.textContent).toContain("Scout");
        });

        it("never says copies alone free space: they move to Deleted files", async () => {
            game.getDriveClearable.mockResolvedValue(found);
            game.clearDrive.mockResolvedValue({ cleared: true, waiting: [] });
            part = new DriveFree({ target, props: {} });
            await settle();
            byId("driveFreeRow-trash")?.querySelector("input")?.click();
            await tick();
            // With deleted files kept, the copies add nothing to what is freed
            expect(byId("driveClear")?.textContent).toContain("Clear 620 MB");
            byId("driveFreeRow-leftovers")?.querySelector("input")?.click();
            await tick();
            expect(byId("driveClear")?.textContent).toContain("Move copies to Deleted files");
            // No "0 B" heading over a tap that only moves
            expect(target.querySelector(".drv-big")).toBeNull();
            byId("driveClear")?.click();
            await settle();
            expect(game.clearDrive).toHaveBeenCalledWith({ trash: false, leftovers: false, copies: true });
            expect(byId("driveCleared")?.textContent).toContain("Moved to Deleted files.");
        });

        it("says when there is nothing to clear", async () => {
            game.getDriveClearable.mockResolvedValue({
                trash: { bytes: 0, count: 0 },
                copies: { bytes: 0, count: 0 },
                leftovers: { bytes: 0, looking: false, bricks: [] },
            });
            part = new DriveFree({ target, props: {} });
            await settle();
            expect(byId("driveNothing")).not.toBeNull();
            expect(byId("driveClear")).toBeNull();
        });

        it("says it could not finish looking, with a way to ask again, instead of looking for ever", async () => {
            game.getDriveClearable.mockResolvedValue({ ...found, leftovers: { bytes: 0, looking: true, bricks: [] } });
            vi.useFakeTimers();
            try {
                part = new DriveFree({ target, props: {} });
                await vi.advanceTimersByTimeAsync(0);
                expect(byId("driveLooking")?.textContent).toContain("Still looking at your computers");
                await vi.advanceTimersByTimeAsync(19 * 3000);
                expect(byId("driveLooking")).toBeNull();
                expect(byId("driveGaveUp")?.textContent).toContain("Couldn't finish looking");
                expect(game.getDriveClearable).toHaveBeenCalledTimes(20);
                game.getDriveClearable.mockResolvedValue(found);
                byId("driveLookAgain")?.click();
                await vi.advanceTimersByTimeAsync(0);
                expect(byId("driveGaveUp")).toBeNull();
                expect(byId("driveClear")).not.toBeNull();
            } finally {
                vi.useRealTimers();
            }
        });
    });

    it("lets a tile read only through the chat's file server, never an outside link on its own", () => {
        expect(previewLink({ bucket: "chat", fileId: "a.png" })).toContain("http://uploader.test/chat-file/chat/a.png");
        expect(previewLink({ url: "http://uploader.test/public/a.png" })).toBe("http://uploader.test/public/a.png");
        // A file kept as a link elsewhere is asked for at our file server, which serves only the files it keeps
        expect(previewLink({ url: "https://bots.example/a.png" })).toBe(
            "http://uploader.test/stored-file?link=https%3A%2F%2Fbots.example%2Fa.png"
        );
        expect(previewLink({ url: "https://elsewhere.example/track.png?who=me" })).toBeUndefined();
    });

    describe("Deleted files", () => {
        const deleted = [
            { id: "t1", botId: BOT, name: "old.pdf", sizeBytes: 1024, deletedAt: "2026-11-10T08:00:00.000Z" },
        ];

        it("puts a file back, and removes one for good", async () => {
            game.getDeletedFiles.mockResolvedValue({ files: deleted });
            game.changeDeletedFile.mockResolvedValue({ files: [] });
            part = new DriveDeleted({ target, props: {} });
            await settle();
            expect(rowsText("driveDeletedRow")).toEqual(["old.pdf Brick, 10 Nov. 1 KB Restore Delete now"]);
            byId("driveRestore")?.click();
            await settle();
            expect(game.changeDeletedFile).toHaveBeenCalledWith("restore", "t1");
            expect(byId("driveNoneDeleted")).not.toBeNull();
        });
    });
});
