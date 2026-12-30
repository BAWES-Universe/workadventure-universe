import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { cardPreview } from "../../common/ArtifactPictures";
import { watchPreview, previewAddress } from "./cardPreview";

const fixture = vi.hoisted(() => ({ detail: vi.fn(), team: vi.fn(), artifact: vi.fn(), token: "a" }));
vi.mock("../Connection/LocalUserStore", () => ({ localUserStore: { getAuthToken: () => fixture.token } }));
vi.mock("./Discover/api", () => ({ getDetail: fixture.detail }));
vi.mock("./Library/api", () => ({ itemPicture: fixture.team }));
vi.mock("./versionPicture", () => ({ versionPicture: fixture.artifact }));

describe("the picture that belongs to this card", () => {
    const photos = { card: "https://files.example/card.webp", clip: null };
    const listed = { subjectId: "sky", version: 2, listingId: "public", pictures: { card: null, clip: null } };
    let dispose: (() => void) | undefined;
    afterEach(() => {
        dispose?.();
        vi.useRealTimers();
        vi.clearAllMocks();
        fixture.token = "a";
    });
    it("accepts the old answer and keeps owner-only alternatives out of public cards", () => {
        const read = z.object(cardPreview);
        expect(read.parse({})).toEqual({});
        expect(read.parse({ pictures: { ...photos, moments: ["other"] }, line: "لعبة", summary: "private" })).toEqual({
            pictures: photos,
            line: "لعبة",
        });
        expect(read.parse({ pictures: { card: 42 } }).pictures).toBeUndefined();
    });
    it("uses a supplied still without a request or loading the artifact itself", () => {
        const show = vi.fn();
        dispose = watchPreview(document.createElement("span"), { ...listed, pictures: photos }, undefined, false, show);
        expect(show).toHaveBeenCalledWith({ card: photos.card, clip: undefined });
        expect(fixture.artifact).not.toHaveBeenCalled();
        expect(fixture.detail).not.toHaveBeenCalled();
        expect(previewAddress("data:image/svg+xml;base64,AA==")).toBeUndefined();
        expect(previewAddress("data:text/html;base64,AA==")).toBeUndefined();
    });
    it("never adopts a newer listing even for the same artifact", async () => {
        vi.useFakeTimers();
        fixture.detail.mockResolvedValue({ item: { ...listed, version: 3, pictures: photos } });
        const show = vi.fn();
        dispose = watchPreview(document.createElement("span"), listed, undefined, false, show);
        await vi.advanceTimersByTimeAsync(31000);
        await vi.dynamicImportSettled();
        expect(fixture.detail).toHaveBeenCalledWith("public");
        expect(show).toHaveBeenCalledTimes(1);
        expect(fixture.artifact).not.toHaveBeenCalled();
    });
    it("reads a team copy only by its item id and version, and drops a response after sign-out", async () => {
        const show = vi.fn();
        fixture.team.mockResolvedValue({ pictures: photos });
        dispose = watchPreview(
            document.createElement("span"),
            { subjectId: "copy", version: 3, team: true },
            undefined,
            false,
            show
        );
        fixture.token = "b";
        await vi.dynamicImportSettled();
        expect(fixture.team).toHaveBeenCalledWith("copy", 3);
        expect(show).toHaveBeenCalledTimes(1);
        expect(fixture.artifact).not.toHaveBeenCalled();
    });
});
