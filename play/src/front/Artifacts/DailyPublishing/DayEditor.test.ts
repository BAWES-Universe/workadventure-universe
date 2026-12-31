import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import words from "../../../i18n/en-US/dailyPublishing";
import { type Day, type Item, loadProfile, saveNote, savePin } from "./api";
import DayEditor from "./DayEditor.svelte";
import { NOTE_MAX, WHY_MAX } from "./limits";
import ProfilePinsPage from "./ProfilePinsPage.svelte";

vi.mock("./api", () => ({ saveNote: vi.fn(), savePin: vi.fn(), loadProfile: vi.fn() }));

const quiz: Item = { artifactId: "quiz", version: 3, title: "Quiz", kind: "app", makerName: "Mira", canPin: true };
const day: Day = { date: "2026-12-14", items: [quiz], note: "My private draft" };
const pin = { ...quiz, why: "Added a hint" };
function button(name: string) {
    const element = Array.from(document.querySelectorAll("button")).find((el) => el.textContent?.trim() === name);
    if (!element) throw new Error("Expected button " + name);
    return element;
}
async function write(field: HTMLTextAreaElement, value: string) {
    field.value = value;
    field.dispatchEvent(new Event("input"));
    await tick();
}

describe("Private publishing notes and deliberate public pins", () => {
    let view: DayEditor | undefined;
    let profile: ProfilePinsPage | undefined;
    const onNote = vi.fn();
    const onPins = vi.fn();
    const onOpen = vi.fn();
    const props = { day, pins: [], words, onNote, onPins, onOpen };

    afterEach(() => {
        view?.$destroy();
        profile?.$destroy();
        view = undefined;
        profile = undefined;
        vi.resetAllMocks();
        document.body.innerHTML = "";
    });

    it("opens the original version and never includes a private note in the public explanation", async () => {
        vi.mocked(savePin).mockResolvedValue({ pins: [pin] });
        view = new DayEditor({ target: document.body, props });
        button(words.pin).click();
        await tick();
        const fields = document.querySelectorAll("textarea");
        expect(fields[0].value).toBe("");
        expect(fields[1].value).toBe(day.note);
        expect(document.body.textContent).toContain(words.pinNotice);
        expect(button(words.savePin).disabled).toBe(true);
        await write(fields[0], pin.why);
        button(words.savePin).click();
        await vi.waitFor(() => expect(onPins).toHaveBeenCalledWith([pin]));
        expect(savePin).toHaveBeenCalledWith(quiz, pin.why, undefined);
        expect(saveNote).not.toHaveBeenCalled();
        document.querySelector<HTMLButtonElement>(".project")?.click();
        expect(onOpen).toHaveBeenCalledWith(quiz);
    });

    it("stops typing at the size of a reason and of a note", async () => {
        view = new DayEditor({ target: document.body, props });
        button(words.pin).click();
        await tick();
        const fields = document.querySelectorAll("textarea");
        expect(fields[0].maxLength).toBe(WHY_MAX);
        expect(fields[1].maxLength).toBe(NOTE_MAX);
    });

    it("leaves team and unavailable versions unpinnable and allows old pins to be removed", async () => {
        vi.mocked(savePin).mockResolvedValue({ pins: [] });
        const items = [
            { ...quiz, version: 1, teamCopyId: "copy" },
            { ...quiz, version: 2, canPin: false },
        ];
        view = new DayEditor({ target: document.body, props: { ...props, day: { ...day, items }, pins: [pin] } });
        expect(document.body.textContent).not.toContain(words.pin);
        button(words.unpin).click();
        await vi.waitFor(() => expect(onPins).toHaveBeenCalledWith([]));
        expect(savePin).toHaveBeenCalledWith(pin, null, undefined);
    });

    it("keeps the reason being typed when another pin is removed", async () => {
        const other = { ...pin, artifactId: "other", title: "Other" };
        vi.mocked(savePin).mockResolvedValue({ pins: [] });
        view = new DayEditor({ target: document.body, props: { ...props, pins: [other] } });
        button(words.pin).click();
        await tick();
        const field = document.querySelector("textarea");
        if (!field) throw new Error("Missing reason");
        await write(field, "Half a reason");
        button(words.unpin).click();
        await vi.waitFor(() => expect(onPins).toHaveBeenCalledWith([]));
        await tick();
        expect(field.isConnected).toBe(true);
        expect(field.value).toBe("Half a reason");
        // "Saved" under an open reason would read as if that reason was saved.
        expect(document.body.textContent).not.toContain(words.saved);
    });

    it("follows a fresh note for the same day until I start writing, including an unsaved deletion", async () => {
        view = new DayEditor({ target: document.body, props });
        const field = document.querySelector("textarea") as HTMLTextAreaElement;
        view.$set({ day: { ...day, note: "Updated elsewhere" } });
        await tick();
        expect(field.value).toBe("Updated elsewhere");
        expect(button(words.saveNote).disabled).toBe(true);
        await write(field, "");
        view.$set({ day: { ...day, note: "Updated again" } });
        await tick();
        expect(field.value).toBe("");
        expect(button(words.saveNote).disabled).toBe(false);
        await write(field, "Updated again");
        view.$set({ day: { ...day, note: undefined } });
        await tick();
        expect(field.value).toBe("");
        expect(button(words.saveNote).disabled).toBe(true);
    });

    it("does not move a delayed private note into another day", async () => {
        let finish!: (result: { date: string; note: string }) => void;
        vi.mocked(saveNote).mockImplementation(
            () =>
                new Promise((resolve) => {
                    finish = resolve;
                })
        );
        view = new DayEditor({ target: document.body, props });
        const field = document.querySelector("textarea");
        if (!field) throw new Error("Missing note");
        await write(field, "Keep this private");
        button(words.saveNote).click();
        expect(saveNote).toHaveBeenCalledWith(day.date, "Keep this private", undefined);
        view.$set({ day: { date: "2026-12-15", items: [] } });
        await tick();
        finish({ date: day.date, note: "Keep this private" });
        await tick();
        expect(onNote).not.toHaveBeenCalled();
        expect(field.value).toBe("");
    });

    it("shows just the current person's public pins and no editing actions", async () => {
        vi.mocked(loadProfile)
            .mockResolvedValueOnce({ pins: [pin] })
            .mockResolvedValueOnce({ pins: [] });
        profile = new ProfilePinsPage({ target: document.body, props: { userId: "sara", words, onOpen } });
        await vi.waitFor(() => expect(document.body.textContent).toContain(pin.why));
        expect(document.body.textContent).not.toContain(words.unpin);
        expect(document.querySelector("textarea")).toBeNull();
        profile.$set({ userId: "nora" });
        await vi.waitFor(() => expect(document.body.textContent).toContain(words.unavailable));
        expect(document.body.textContent).not.toContain(pin.why);
    });
});
