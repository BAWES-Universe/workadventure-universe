import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";
import { characters, ownPicture, publicVersion } from "./sharePicture";
import SharePicture from "./SharePicture.svelte";
import { forgetVersionPictures } from "./versionPicture";

const api = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn(), saved: vi.fn(), token: "owner" }));
vi.mock("../../i18n/i18n-svelte", () => ({ locale: writable("en-US") }));
vi.mock("../Connection/LocalUserStore", () => ({ localUserStore: { getAuthToken: () => api.token } }));
vi.mock("./ArtifactApi", () => ({ fetchArtifactPicture: api.read, saveArtifactPicture: api.save }));
vi.mock("./versionPicture", () => ({ forgetVersionPictures: vi.fn() }));

const response = {
    title: "Sky Harbor",
    credit: "By Sara with Brick",
    picture: null,
    createdAt: "today",
    line: "Fly over islands.",
    pictures: {
        link: "https://files.example/og.jpg",
        card: "https://files.example/card.webp",
        clip: null,
        automatic: "https://files.example/start.webp",
        choice: "auto",
        moments: ["https://files.example/1.webp", "https://files.example/2.webp", "https://files.example/3.webp"],
    },
};
const target = document.createElement("div");
let view: SharePicture | undefined;
function mount(props: Record<string, unknown> = {}) {
    document.body.appendChild(target);
    view = new SharePicture({
        target,
        props: { id: "id", version: 2, title: "Private edit", chat: undefined, onSaved: api.saved, ...props },
    });
}
const ROW = '[data-testid="editDescription"]';
const field = () => target.querySelector("textarea")!;
const type = async (text: string) => {
    field().value = text;
    field().dispatchEvent(new Event("input"));
    await tick();
};
const button = (selector: string) => target.querySelector<HTMLButtonElement>(selector)!;
const tap = async (selector: string) => {
    button(selector).click();
    await tick();
};
describe("Share's versioned picture", () => {
    beforeEach(() => {
        api.token = "owner";
        api.read.mockResolvedValue(response);
        api.save.mockResolvedValue(response);
    });
    afterEach(() => {
        view?.$destroy();
        view = undefined;
        target.innerHTML = "";
        target.remove();
        vi.clearAllMocks();
    });
    it("has every card ask again after a save, also when Share was closed before the answer", async () => {
        mount();
        await vi.waitFor(() => expect(button(ROW)).toBeTruthy());
        await tap(ROW);
        await type("Fly between islands.");
        let answer: (value: unknown) => void = () => undefined;
        api.save.mockReturnValue(
            new Promise((done) => {
                answer = done;
            })
        );
        await tap('form button[type="submit"]');
        expect(api.save).toHaveBeenCalledOnce();
        view?.$destroy();
        view = undefined;
        answer(response);
        await vi.waitFor(() => expect(forgetVersionPictures).toHaveBeenCalledOnce());
        expect(api.saved).not.toHaveBeenCalled();
    });
    it("uses the published title, picture and credit, not a newer draft", async () => {
        expect(publicVersion({ kind: "published", version: 2, at: "today", changes: true }, 3)).toBe(2);
        expect(publicVersion({ kind: "live" }, 3)).toBe(3);
        mount();
        await vi.waitFor(() => expect(target.textContent).toContain("By Sara with Brick"));
        expect(target.textContent).toContain("Sky Harbor");
        expect(target.textContent).not.toContain("Private edit");
        expect(target.querySelector("img")?.src).toBe(response.pictures.link);
        expect(api.read).toHaveBeenCalledWith("id", 2, undefined, undefined);
    });
    it("discards a choice on back, saves it only on Done", async () => {
        mount();
        await vi.waitFor(() => expect(button(".change")).toBeTruthy());
        await tap(".change");
        expect(target.querySelectorAll(".tile")).toHaveLength(5);
        await tap('[aria-label="Moment 2"]');
        await tap(".back");
        expect(api.save).not.toHaveBeenCalled();
        await tap(".change");
        expect(button('[aria-label="Title screen"]').getAttribute("aria-pressed")).toBe("true");
        await tap('[aria-label="Moment 3"]');
        await tap(".done");
        expect(api.save).toHaveBeenCalledWith("id", 2, undefined, { choice: "moment3" }, "en");
        expect(api.saved).toHaveBeenCalledOnce();
    });
    it("writes the description in place, counting characters as people see them, and can clear it", async () => {
        expect(characters("👩‍🚀مُ")).toBe(2);
        mount();
        await vi.waitFor(() => expect(button(ROW)?.textContent).toContain("Fly over islands."));
        await tap(ROW);
        expect(field().value).toBe("Fly over islands.");
        await type("مُ".repeat(60));
        expect(target.textContent).toContain("60 of 80");
        await type("a".repeat(81));
        expect(button('form [type="submit"]').disabled).toBe(true);
        await type("");
        await tap('form [type="submit"]');
        expect(api.save).toHaveBeenCalledWith("id", 2, undefined, { line: null }, "en");
        // The description is not the picture: nothing is said about other apps keeping the earlier one
        await vi.waitFor(() => expect(api.saved).toHaveBeenCalledOnce());
        expect(target.textContent).not.toContain("Other apps may keep");
    });
    it("saves nothing when the words are left as they are, on Enter or Cancel", async () => {
        mount();
        await vi.waitFor(() => expect(button(ROW)).toBeTruthy());
        await tap(ROW);
        field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await tick();
        expect(target.querySelector("textarea")).toBeNull();
        await tap(ROW);
        await type("Something else.");
        field().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await tick();
        expect(button(ROW).textContent).toContain("Fly over islands.");
        expect(api.save).not.toHaveBeenCalled();
    });
    it("offers to add a description where there is none", async () => {
        api.read.mockResolvedValue({ ...response, line: null });
        mount();
        await vi.waitFor(() => expect(button(ROW)?.textContent).toContain("Add a short description"));
    });
    it("offers the Brick's newer words beside the owner's, and takes them on Use", async () => {
        const offered = vi.fn();
        api.read.mockResolvedValue({ ...response, suggestion: "Fly over islands, now at night." });
        api.save.mockResolvedValue({ ...response, line: "Fly over islands, now at night." });
        mount({ makerName: "Brick", onSuggestion: offered });
        await vi.waitFor(() => expect(target.textContent).toContain("Brick suggests"));
        expect(offered).toHaveBeenCalledWith("Fly over islands, now at night.");
        await tap('[data-testid="useSuggestion"]');
        expect(api.save).toHaveBeenCalledWith("id", 2, undefined, { line: "Fly over islands, now at night." }, "en");
        await vi.waitFor(() => expect(target.textContent).not.toContain("Brick suggests"));
        expect(button(ROW).textContent).toContain("Fly over islands, now at night.");
    });
    it("honours an older answer and offers no editing against old Orbit", async () => {
        api.read.mockResolvedValueOnce({ picture: response.pictures.card, createdAt: "today" });
        mount();
        await vi.waitFor(() => expect(target.querySelector("img")?.src).toBe(response.pictures.card));
        expect(button(".change")).toBeNull();
    });
    it("requires an owner choice before offering an edit", async () => {
        api.read.mockResolvedValueOnce({ ...response, pictures: { card: response.pictures.card, clip: null } });
        mount();
        await vi.waitFor(() => expect(target.querySelector("img")?.src).toBe(response.pictures.card));
        expect(button(".change")).toBeNull();
        expect(button(ROW)).toBeNull();
    });
    it("rejects oversized or mislabeled custom pictures before upload", async () => {
        await expect(ownPicture(new File(["text"], "a.svg", { type: "image/svg+xml" }))).rejects.toThrow();
        await expect(
            ownPicture(new File([new Uint8Array(10 * 1024 * 1024 + 1)], "a.jpg", { type: "image/jpeg" }))
        ).rejects.toThrow();
        await expect(
            ownPicture({
                size: 4,
                type: "image/jpeg",
                slice: () => ({ arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)) }),
            } as unknown as File)
        ).rejects.toThrow();
    });
});
