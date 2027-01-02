import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
    getDrive: vi.fn<(words?: string) => Promise<unknown>>(),
    getDriveClearable: vi.fn(() => Promise.resolve({ trash: {}, copies: {} })),
    getBrickFiles: vi.fn(() => Promise.resolve({ made: { files: [] }, sent: { files: [] } })),
    getBrickComputerFiles: vi.fn(() => Promise.resolve({ state: "none" })),
    send: vi.fn<(file: File) => Promise<void>>(),
}));
// Exercise onMount as in the browser.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: api }));
vi.mock("../BrickChat", () => ({ openBrickChat: () => Promise.resolve({ sendFileOrThrow: api.send }) }));
vi.mock("../MyBricksStore", async () => {
    const { readable } = await import("svelte/store");
    return {
        myBricksStore: readable([
            { id: "a", name: "Brick" },
            { id: "b", name: "Brick" },
        ]),
    };
});
vi.mock("../BrickLookPicture", () => ({ brickPicture: vi.fn() }));
vi.mock("../Drive/driveOpen", () => ({ openDriveItem: vi.fn(), openFile: vi.fn() }));
vi.mock("../../../Enum/EnvironmentVariable", () => ({ UPLOADER_URL: "http://uploader.test" }));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: vi.fn() } }));
vi.mock("../../../Artifacts/openYourArtifacts", () => ({ openYourArtifacts: vi.fn() }));
vi.mock("../../../Artifacts/DailyPublishing/mount", () => ({ dailyPublishing: vi.fn() }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { driveView } from "../Drive/Drive";
import { createDriveUploader } from "../Drive/driveUpload";
import DriveWindow from "../../../Components/Cowebsites/DriveCowebsiteComponent.svelte";

const selection = () => ["a", "b", "c"].map((name) => new File([name], name, { lastModified: 1 }));
const overview = { used: 0, bricks: [] };
let screen: DriveWindow | undefined;
const find = (id: string) => document.querySelector<HTMLInputElement>(`[data-testid="${id}"]`);

beforeAll(() => {
    // jsdom's files cannot hand over their bytes this way; browsers' can
    Object.assign(Blob.prototype, {
        arrayBuffer(this: Blob) {
            return new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = () => reject(new Error("read"));
                reader.readAsArrayBuffer(this);
            });
        },
    });
    loadLocale("en-US");
    setLocale("en-US");
});
beforeEach(() => {
    vi.clearAllMocks();
    driveView.set({ screen: "home" });
    api.getDrive.mockResolvedValue(overview);
    api.send.mockResolvedValue(undefined);
});
afterEach(() => {
    screen?.$destroy();
    screen = undefined;
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe("Drive in the window", () => {
    it("clears the previous search immediately, including while the next query is waiting to be sent", async () => {
        vi.useFakeTimers();
        screen = new DriveWindow({ target: document.body, props: { visible: true } });
        const input = find("driveSearch");
        if (!input) throw new Error("No Drive search");
        api.getDrive.mockResolvedValueOnce({ found: [{ type: "page", id: "old", botId: "a", name: "First result" }] });
        input.value = "First";
        input.dispatchEvent(new Event("input"));
        await vi.advanceTimersByTimeAsync(300);
        expect(find("driveFound")?.textContent).toContain("First result");
        api.getDrive.mockResolvedValueOnce({ found: [] });
        input.value = "Second";
        input.dispatchEvent(new Event("input"));
        await tick();
        expect(find("driveFound")).toBeNull();
        expect(find("driveHome")?.textContent).toContain("Second");
        await vi.advanceTimersByTimeAsync(300);
        expect(find("driveNothingFound")?.textContent).toContain("Second");
    });
    it("reads again on focus only while the Drive is visible, and stops on close", async () => {
        screen = new DriveWindow({ target: document.body, props: { visible: true } });
        expect(api.getDrive).toHaveBeenCalledTimes(1);
        window.dispatchEvent(new Event("focus"));
        await tick();
        expect(api.getDrive).toHaveBeenCalledTimes(2);
        screen.$set({ visible: false });
        await tick();
        window.dispatchEvent(new Event("focus"));
        await tick();
        expect(api.getDrive).toHaveBeenCalledTimes(2);
        screen.$set({ visible: true });
        await tick();
        expect(api.getDrive).toHaveBeenCalledTimes(3);
        screen.$destroy();
        screen = undefined;
        window.dispatchEvent(new Event("focus"));
        await tick();
        expect(api.getDrive).toHaveBeenCalledTimes(3);
    });
    it("discards the chooser and its input when another Brick opens", async () => {
        screen = new DriveWindow({ target: document.body, props: { visible: true } });
        const input = find("driveUploadInput");
        if (!input) throw new Error("No file picker");
        Object.defineProperty(input, "files", { value: selection() });
        input.dispatchEvent(new Event("change"));
        await tick();
        expect(find("driveWhich")).not.toBeNull();
        driveView.set({ screen: "brick", botId: "b" });
        await tick();
        expect(find("driveWhich")).toBeNull();
        expect(find("brickFiles")).not.toBeNull();
        expect(find("driveUploadInput")).not.toBe(input);
        input.dispatchEvent(new Event("change"));
        await tick();
        expect(api.send).not.toHaveBeenCalled();
    });
});

describe("Retry a Drive upload", () => {
    it("charges and sends only the unfinished files, then allows the whole batch again", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const upload = createDriveUploader();
        api.send.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("offline"));
        expect(await upload("a", selection())).toBe("failed");
        api.getDrive.mockResolvedValueOnce({ ...overview, used: 1, limit: 3 });
        expect(await upload("a", selection())).toBe("sent");
        expect(api.send.mock.calls.map(([file]) => file.name)).toEqual(["a", "b", "b", "c"]);
        expect(await upload("a", selection())).toBe("sent");
        expect(api.send).toHaveBeenCalledTimes(7);
    });
    it("sends a different file again, even with the same name, size and time", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const upload = createDriveUploader();
        const pick = (words: string) => ["a", "b"].map((name) => new File([words], name, { lastModified: 1 }));
        api.send.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("offline"));
        expect(await upload("a", pick("old"))).toBe("failed");
        expect(await upload("a", pick("new"))).toBe("sent");
        expect(api.send.mock.calls.map(([file]) => file.name)).toEqual(["a", "b", "a", "b"]);
    });
    it("keeps another Brick's upload independent", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const upload = createDriveUploader();
        api.send.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("offline"));
        expect(await upload("a", selection())).toBe("failed");
        expect(await upload("b", selection())).toBe("sent");
        expect(api.send.mock.calls.map(([file]) => file.name)).toEqual(["a", "b", "a", "b", "c"]);
    });
});
