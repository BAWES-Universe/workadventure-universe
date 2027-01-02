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
    it("uses the picture an answer gives beside an empty size, as the list of versions does", async () => {
        fixture.artifact.mockResolvedValue({
            picture: photos.card,
            pictures: { card: null, clip: null },
            createdAt: "x",
        });
        const show = vi.fn();
        dispose = watchPreview(document.createElement("span"), { subjectId: "a", version: 1 }, undefined, false, show);
        await vi.waitFor(() => expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ card: photos.card })));
    });
    it.each([
        ["with a picture", { card: photos.card, createdAt: "x", newer: true }],
        ["that gave its place back", { none: true, createdAt: "x", newer: true }],
    ])("drops the date and line of a card %s once it is refused", async (_, kept) => {
        fixture.artifact.mockResolvedValue(undefined);
        const show = vi.fn();
        const item = { subjectId: "a", version: 1 };
        dispose = watchPreview(document.createElement("span"), item, undefined, false, show, kept);
        await vi.waitFor(() => expect(show).toHaveBeenLastCalledWith({ none: true }));
    });
    it.each([
        ["refused", undefined, 0],
        ["never made", { picture: null, createdAt: "x" }, 31000],
    ])("says a chat card has no picture once it is %s, not before", async (_, answer, after) => {
        vi.useFakeTimers();
        fixture.artifact.mockResolvedValue(answer);
        const show = vi.fn();
        dispose = watchPreview(document.createElement("span"), { subjectId: "a", version: 1 }, undefined, false, show);
        await vi.dynamicImportSettled();
        if (after) {
            await vi.advanceTimersByTimeAsync(11000);
            expect(show).not.toHaveBeenCalledWith(expect.objectContaining({ none: true }));
            await vi.advanceTimersByTimeAsync(after - 11000);
        }
        await vi.waitFor(() => expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ none: true })));
    });
});
