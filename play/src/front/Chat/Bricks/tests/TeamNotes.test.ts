// @vitest-environment jsdom
import { tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { readTeamCard, forThisChat } from "../Team/TeamCard";
import { teamNotes } from "../Team/TeamNotes";
import TeamNotesPage from "../Team/TeamNotesPage.svelte";
import TeamNoteCard from "../Team/TeamNoteCard.svelte";

vi.hoisted(() => {
    Object.assign(window, { env: { MATRIX_DOMAIN: "chat.test" } });
});
const api = vi.hoisted(() => ({ teamNotes: vi.fn(), getMyMemory: vi.fn() }));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: api }));
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));

const id = "shared";
const words = "  No hashtags.\n<Exact> & only this. ";
const note = { id: "n", text: words, by: "Omar", at: "2026-12-14T14:00:00Z", savedBy: null, savedAt: null };
const data = { botId: id, holder: false, part: "uses", runners: ["Adam", "Sara"], notes: [], suggestions: [] };
const card = { kind: "note" as const, botId: id, text: words };
const components: { $destroy: () => void }[] = [];
const removed = vi.fn();
const show = () => {
    components.push(
        new TeamNotesPage({
            target: document.body,
            props: { brickId: id, name: "Social Brick", onBack: vi.fn(), onRemoved: removed },
        })
    );
};
const button = (text: string) =>
    Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === text);
const settle = async () => {
    await new Promise<void>((done) => {
        setTimeout(done, 0);
    });
    await tick();
};
beforeEach(() => {
    vi.clearAllMocks();
    loadLocale("en-US");
    setLocale("en-US");
    api.teamNotes.mockResolvedValue(data);
    api.getMyMemory.mockResolvedValue({ items: [] });
});
afterEach(() => {
    for (const c of components.splice(0)) c.$destroy();
    document.body.innerHTML = "";
});
describe("exact words from this Brick", () => {
    it("accepts only the matching local Brick and this team's actual asker", () => {
        const content = { msgtype: "m.notice", "universe.team": card };
        expect(readTeamCard("@bot_shared:chat.test", content)).toEqual(card);
        expect(readTeamCard("@bot_shared:elsewhere.test", content)).toBeUndefined();
        expect(readTeamCard("@person:chat.test", content)).toBeUndefined();
        expect(readTeamCard("@bot_another:chat.test", content)).toBeUndefined();
        expect(forThisChat(card, id, true, "@omar:chat.test")).toBe(false);
        expect(forThisChat({ ...card, askedBy: "@sara:chat.test" }, id, true, "@omar:chat.test")).toBe(false);
        expect(forThisChat({ ...card, askedBy: "@omar:chat.test" }, id, true, "@omar:chat.test")).toBe(true);
        expect(forThisChat(card, "other", false, "@omar:chat.test")).toBe(false);
    });
    it.each([
        ["uses", "Suggest it", "suggest"],
        ["runs", "Save for the team", "save"],
    ])("only shares a %s member's approved text", async (part, label, action) => {
        api.teamNotes.mockResolvedValue({ ...data, part });
        components.push(
            new TeamNoteCard({
                target: document.body,
                props: { messageId: part, card, team: false, notes: teamNotes(id) },
            })
        );
        await settle();
        expect(document.querySelector(".bkt-exact")?.textContent).toBe(words);
        expect(api.teamNotes).toHaveBeenCalledExactlyOnceWith(id, undefined);
        button(label)?.click();
        await settle();
        expect(api.teamNotes).toHaveBeenLastCalledWith(id, { action, text: words, confirmed: true });
        expect(document.querySelector(".bkt-exact")).toBeNull();
    });
    it("leaves a private note private in Arabic", async () => {
        loadLocale("ar-SA");
        setLocale("ar-SA");
        components.push(
            new TeamNoteCard({
                target: document.body,
                props: { messageId: "private", card, team: false, notes: teamNotes(id) },
            })
        );
        await settle();
        expect(document.body.textContent).toContain("هل تقترح هذا على الفريق؟");
        button("لي فقط")?.click();
        await settle();
        expect(api.teamNotes).toHaveBeenCalledExactlyOnceWith(id, undefined);
        expect(document.querySelector(".bkt-exact")).toBeNull();
    });
    it("shows the author and date, and submits the displayed suggestion verbatim", async () => {
        api.teamNotes.mockResolvedValue({
            ...data,
            part: "runs",
            suggestions: [note],
            notes: [{ ...note, id: "a", text: "Open Friday" }],
        });
        show();
        await settle();
        expect(document.querySelector('[data-testid="teamSavedNote"]')?.textContent).toContain(
            "From Omar · 14 December"
        );
        expect(document.querySelector('[data-testid="teamSuggestion"] strong')?.textContent).toBe(words);
        button("Save for the team")?.click();
        await settle();
        expect(api.teamNotes).toHaveBeenLastCalledWith(id, { action: "accept", id: "n", text: words });
    });
    it("removes the open list after loss of membership and ignores an older outstanding response", async () => {
        api.teamNotes.mockResolvedValue({ ...data, suggestions: [note], notes: [note] });
        show();
        await settle();
        expect(document.querySelector('[data-testid="teamSuggestion"]')).toBeNull();
        expect(document.querySelector('[data-testid="teamSavedNote"]')).not.toBeNull();
        let late: ((data: unknown) => void) | undefined;
        api.teamNotes
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        late = resolve;
                    })
            )
            .mockRejectedValueOnce({ status: 403 });
        window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new Event("focus"));
        await settle();
        late?.({ ...data, notes: [note] });
        await settle();
        expect(removed).toHaveBeenCalledOnce();
        expect(document.querySelector('[data-testid="teamSavedNote"]')).toBeNull();
    });
});
