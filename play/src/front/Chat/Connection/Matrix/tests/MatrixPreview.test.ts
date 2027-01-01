import type { Room } from "matrix-js-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { senderPreview } from "../MatrixPreview";
import { renderFile } from "../../../../FileViewer/preview/render";
import { convertFile } from "../../../../FileViewer/preview/preview";

vi.mock("../../../../FileViewer/preview/render", () => ({ renderFile: vi.fn() }));
vi.mock("../../../../FileViewer/preview/preview", async (original) => ({
    ...(await original<Record<string, unknown>>()),
    convertFile: vi.fn(),
}));
const uploadContent = vi.fn((_blob: Blob) => Promise.resolve({ content_uri: "mxc://chat.test/picture" }));
const room = (encrypted: boolean) =>
    ({ client: { uploadContent }, hasEncryptionStateEvent: () => encrypted } as unknown as Room);
const file = new File(["sample"], "Sample.doc");
beforeEach(() => {
    vi.mocked(renderFile).mockImplementation(async (source, convert) => {
        await convert?.(source);
        return { picture: "data:image/jpeg;base64,/9j/U2FtcGxl" };
    });
});
afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
});
describe("sender pictures", () => {
    it("only requests conversion on an explicitly plain send", async () => {
        const info = await senderPreview(room(false), file, () => true);
        expect(convertFile).toHaveBeenCalledOnce();
        expect(info?.thumbnail_url).toBe("mxc://chat.test/picture");
        expect(info?.thumbnail_info.size).toBeLessThanOrEqual(100_000);
    });
    it("sends encrypted thumbnails in thumbnail_file without contacting Orbit", async () => {
        const info = await senderPreview(room(true), file, () => false);
        expect(convertFile).not.toHaveBeenCalled();
        expect(info?.thumbnail_url).toBeUndefined();
        expect(info?.thumbnail_file?.url).toBe("mxc://chat.test/picture");
        expect(info?.thumbnail_file?.v).toBe("v2");
        expect(uploadContent.mock.calls[0][0].type).not.toBe("image/jpeg");
    });
    it("skips songs, forwarded HTML and unknown room state", async () => {
        expect(await senderPreview(room(false), new File(["audio"], "Song.mp3"), () => true)).toBeUndefined();
        expect(await senderPreview(room(false), new File(["page"], "Page.html"), () => true)).toBeUndefined();
        expect(await senderPreview({} as Room, file, () => true)).toBeUndefined();
        expect(uploadContent).not.toHaveBeenCalled();
        expect(renderFile).not.toHaveBeenCalled();
    });
    it("lets a send finish when a picture misses its two seconds", async () => {
        vi.useFakeTimers();
        let finish!: () => void;
        vi.mocked(renderFile).mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finish = () => resolve({ picture: "data:image/jpeg;base64,/9j/U2FtcGxl" });
                })
        );
        const result = senderPreview(room(false), file, () => true);
        await vi.advanceTimersByTimeAsync(2000);
        expect(await result).toBeUndefined();
        finish();
        await vi.runAllTimersAsync();
        expect(uploadContent).not.toHaveBeenCalled();
    });
});
