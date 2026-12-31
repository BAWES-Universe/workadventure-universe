import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openChatFileInViewer } from "../../../src/front/FileViewer/openFileViewer";
import { forgetLaterAddress, laterAddress, resolveFileAddress } from "../../../src/front/FileViewer/laterFiles";
import type { FileViewerSource } from "../../../src/front/WebRtc/CoWebsite/FileViewerCoWebsite";

const mocks = vi.hoisted(() => ({
    saveMessageFiles: vi.fn(),
    sendFileTo: vi.fn(),
    openSendTo: vi.fn(),
    add: vi.fn(),
    revoke: vi.fn(),
}));

vi.mock("../../../src/front/Chat/Components/Room/MessageActions/availableActions", () => ({
    saveMessageFiles: mocks.saveMessageFiles,
    sendFileTo: mocks.sendFileTo,
}));
vi.mock("../../../src/front/Artifacts/sendToStore", () => ({ openSendTo: mocks.openSendTo }));
vi.mock("../../../src/front/Stores/CoWebsiteStore", async () => {
    const { writable } = await import("svelte/store");
    return {
        coWebsites: Object.assign(writable([]), { add: mocks.add, remove: vi.fn() }),
        openedByPersonCoWebsite: (coWebsite: unknown) => coWebsite,
    };
});
vi.mock("../../../src/front/Chat/ChatSheetStore", () => ({ lowerChatSheet: vi.fn() }));
vi.mock("../../../src/front/Stores/SideWindowInFrontStore", () => ({ bringOpenHereInFront: vi.fn() }));
vi.mock("../../../src/front/WebRtc/CoWebsite/FileViewerCoWebsite", () => ({
    FileViewerCoWebsite: class {
        constructor(public readonly source: unknown) {}
    },
}));

/** The test DOM's Blob has no `text()`. */
function textOf(blob: Blob | undefined): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            if (typeof reader.result === "string") resolve(reader.result);
            else reject(new Error("The file was not read as text"));
        };
        reader.onerror = () => reject(new Error("The file could not be read"));
        if (blob) reader.readAsText(blob);
        else reject(new Error("No file was made"));
    });
}

const page = new TextEncoder().encode("<!doctype html><p>This week</p>").buffer as ArrayBuffer;

/** The window's buttons for a big page whose message has gone since the window read it. */
function openThenLoseTheMessage(): FileViewerSource {
    const fetchAddress = () => Promise.resolve("blob:the-message-held-this");
    openChatFileInViewer({ url: laterAddress("$big", fetchAddress), name: "week.html" });
    forgetLaterAddress("$big", fetchAddress);
    return (mocks.add.mock.calls[0][0] as { source: FileViewerSource }).source;
}

describe("a big file open in the window after its message is gone", () => {
    const blobs = new Map<string, Blob>();

    beforeEach(() => {
        URL.createObjectURL = vi.fn((blob: Blob) => {
            const url = `blob:test-${blobs.size}`;
            blobs.set(url, blob);
            return url;
        });
        URL.revokeObjectURL = mocks.revoke;
    });

    afterEach(() => {
        blobs.clear();
        vi.clearAllMocks();
    });

    it("still saves, from what the window read", async () => {
        mocks.saveMessageFiles.mockImplementation(async (files: { url: string; name: string }[]) => {
            const address = await resolveFileAddress(files[0].url);
            expect(files[0].name).toBe("week.html");
            await expect(textOf(blobs.get(address))).resolves.toBe("<!doctype html><p>This week</p>");
            expect(mocks.revoke).not.toHaveBeenCalled();
        });

        await openThenLoseTheMessage().download(page);

        expect(mocks.saveMessageFiles).toHaveBeenCalledOnce();
        expect(mocks.revoke).toHaveBeenCalledWith("blob:test-0");
    });

    it("still sends, from what the window read", async () => {
        openThenLoseTheMessage().sendTo?.(page);

        expect(mocks.sendFileTo).not.toHaveBeenCalled();
        const request = mocks.openSendTo.mock.calls[0][0] as { fileName: string; makeFile: () => Promise<File> };
        expect(request.fileName).toBe("week.html");
        const file = await request.makeFile();
        expect(file.name).toBe("week.html");
        expect(file.type).toBe("application/octet-stream");
        await expect(textOf(file)).resolves.toBe("<!doctype html><p>This week</p>");
    });
});
