import { tick } from "svelte";
import { afterEach, describe, it, expect, vi } from "vitest";
import { creditAction, lessons, previewOf, teachingTap, type Lesson } from "../lesson";
import LessonCard from "../LessonCard.svelte";

const offer = { id: "request", kind: "offer", question: "How do you price a menu?" } as const;
const invitation = {
    id: "invite",
    kind: "invitation",
    question: offer.question,
    person: "Noor",
    learner: "Scout",
    title: "Price a menu",
    taughtAt: "2026-12-12T00:00:00Z",
} as const;
const steps = "Add up what each item costs to make.\nCompare with three places nearby.";
const approved = { steps, review: "checked", marked: [] };
let ui: LessonCard;
const send = vi.fn<(body: Record<string, unknown>) => Promise<unknown>>();
const thank = vi.fn<() => Promise<void>>();
const openPage = vi.fn();
function show(card: Lesson, ar = false) {
    ui = new LessonCard({ target: document.body, props: { card, ar, name: "Moss", send, thank, openPage } });
}
const button = (words: string) =>
    Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === words);
const items = (selector: string) => Array.from(document.querySelectorAll(selector)).map((item) => item.textContent);
async function tap(words: string) {
    const which = button(words);
    expect(which).toBeDefined();
    which!.click();
    await tick();
    await tick();
}
afterEach(() => {
    ui?.$destroy();
    document.body.innerHTML = "";
    vi.resetAllMocks();
});
describe("Learning in chat", () => {
    it("asks with the exact approved question, only on tap", async () => {
        show(offer);
        expect(document.body.textContent).toContain(offer.question);
        expect(send).not.toHaveBeenCalled();
        await tap("Ask them");
        expect(send).toHaveBeenCalledWith({ action: "ask", id: "request", question: offer.question });
    });
    it("continues without asking on Do it without", async () => {
        show(offer);
        await tap("Do it without");
        expect(send).toHaveBeenCalledWith({ action: "without", id: "request" });
    });
    it("requires a passing preview and submits the exact displayed bytes once", async () => {
        send.mockResolvedValueOnce(approved);
        show(invitation);
        expect(button("Teach Scout")).toBeUndefined();
        await tap("See what Scout gets");
        // A numbered list on screen. The bytes sent stay exactly the checked ones.
        expect(items('[data-testid="reviewedSteps"] li')).toEqual(steps.split("\n"));
        const text = steps;
        const yes = button("Teach Scout")!;
        yes.click();
        yes.click();
        await tick();
        expect(send.mock.calls).toEqual([
            [{ action: "preview", id: "invite" }],
            [{ action: "teach", id: "invite", review: "checked", steps: text }],
        ]);
    });
    it("marks private words and needs a new check on the edited words", async () => {
        send.mockResolvedValueOnce({ steps: "Call Rami", review: null, marked: ["Rami"] }).mockResolvedValueOnce(
            approved
        );
        show(invitation);
        await tap("See what Scout gets");
        expect(document.querySelector("mark")?.textContent).toBe("Rami");
        expect(button("Teach Scout")).toBeUndefined();
        const edit = document.querySelector("textarea")!;
        edit.value = steps;
        edit.dispatchEvent(new Event("input"));
        await tick();
        await tap("Check steps");
        expect(send.mock.calls[1]).toEqual([{ action: "preview", id: "invite", steps }]);
        await tap("Change steps");
        expect(button("Teach Scout")).toBeUndefined();
        await tap("Not now");
        expect(send.mock.calls[send.mock.calls.length - 1]).toEqual([{ id: "invite", action: "decline" }]);
    });
    it("fails closed on a missing review and gives a persistent opt-out", async () => {
        send.mockRejectedValueOnce(new Error("offline"));
        show(invitation);
        await tap("See what Scout gets");
        expect(button("Teach Scout")).toBeUndefined();
        expect(document.querySelector('[role="alert"]')).toBeTruthy();
        await tap("Never ask me again");
        expect(send).toHaveBeenCalledWith({ action: "never", id: "invite" });
        expect(() => previewOf({ review: "yes", steps, marked: ["private"] })).toThrow();
    });
    it("shows Arabic consent right-to-left and a neutral no-match state", async () => {
        show(invitation, true);
        expect(document.querySelector("section")?.dir).toBe("rtl");
        await tap("ليس الآن");
        expect(send).toHaveBeenCalledWith({ id: "invite", action: "decline" });
        ui.$set({ card: { id: "request", kind: "nobody" }, ar: false });
        await tick();
        expect(document.body.textContent).toContain("Nobody could teach me this time.");
        expect(document.body.textContent).not.toContain("Noor");
        expect(lessons({ cards: [{ kind: "invitation", id: "invite" }] })).toEqual([]);
    });
    it("shows learned steps and never thanks automatically", async () => {
        const learned = {
            kind: "learned",
            id: "learned",
            title: "Price a menu",
            person: "Faris",
            teacher: "Pip",
            teacherId: "pip",
            helpId: "thanks",
            thanked: false,
            steps,
        } as const;
        show(learned);
        await tap("See the steps");
        expect(items("ol.steps li")).toEqual(steps.split("\n"));
        expect(thank).not.toHaveBeenCalled();
        await tap("Say thanks");
        expect(thank).toHaveBeenCalledWith("thanks", "thank");
        ui.$set({ card: { ...learned, thanked: true } });
        await tick();
        await tap("Take back thanks");
        expect(thank).toHaveBeenCalledWith("thanks", "undo");
        ui.$set({
            card: {
                kind: "credited",
                id: "thanks",
                learner: "Scout",
                title: "Price a menu",
                person: "Noor",
                brickThanks: 7,
                personThanks: 9,
            },
        });
        await tick();
        expect(document.body.textContent).toContain("7 thanks");
        expect(document.body.textContent).toContain("9 thanks");
        await tap("See Moss’s page");
        expect(openPage).toHaveBeenCalledOnce();
    });
});

describe("Exact step review", () => {
    const reviewed = {
        steps: "Use the Aurora method.\nKeep both columns.",
        review: "bound",
        marked: [],
        cautions: ["Aurora"],
    };
    it("requires a separate choice to keep an uncertain word before sending the reviewed bytes", async () => {
        send.mockResolvedValueOnce(reviewed);
        show(invitation);
        await tap("See what Scout gets");
        expect(document.querySelector(".cautions mark")?.textContent).toBe("Aurora");
        expect(items('[data-testid="reviewedSteps"] li')).toEqual(reviewed.steps.split("\n"));
        expect(button("Teach Scout")?.disabled).toBe(true);
        await tap("Teach Scout");
        expect(send).toHaveBeenCalledTimes(1);
        expect(() => teachingTap(invitation, reviewed)).toThrow();
        document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
        await tick();
        expect(button("Teach Scout")?.disabled).toBe(false);
        await tap("Teach Scout");
        expect(send.mock.calls[1]).toEqual([
            { action: "teach", id: "invite", steps: reviewed.steps, review: "bound", acknowledged: true },
        ]);
        expect(teachingTap(invitation, approved, true)).not.toHaveProperty("acknowledged");
    });
    it("requires a fresh confirmation after editing and checking again", async () => {
        send.mockResolvedValueOnce(reviewed).mockResolvedValueOnce({ ...reviewed, review: "new-review" });
        show(invitation);
        await tap("See what Scout gets");
        document.querySelector<HTMLInputElement>("input")!.click();
        await tick();
        await tap("Change steps");
        await tap("Check steps");
        expect(document.querySelector<HTMLInputElement>("input")!.checked).toBe(false);
        expect(button("Teach Scout")?.disabled).toBe(true);
        expect(send.mock.calls[1]).toEqual([{ action: "preview", id: "invite", steps: reviewed.steps }]);
    });
    it("a hard mark can never be confirmed away, even together with an uncertain word", async () => {
        const blocked = {
            ...reviewed,
            steps: "Use Aurora at https://example.invalid",
            review: null,
            marked: ["https://example.invalid"],
        };
        send.mockResolvedValueOnce(blocked);
        show(invitation);
        await tap("See what Scout gets");
        expect(document.querySelector('[role="alert"] mark')?.textContent).toBe("https://example.invalid");
        expect(document.querySelector(".cautions mark")?.textContent).toBe("Aurora");
        expect(document.querySelector("input")).toBeNull();
        expect(button("Teach Scout")).toBeUndefined();
        expect(() => teachingTap(invitation, { ...blocked, review: "invalid" }, true)).toThrow();
    });
    it("shows the checked question to the teacher for a custom activity only", async () => {
        const question = "How do you bind a notebook?";
        show({ ...invitation, title: "A new skill", question });
        expect(document.querySelector(".question")?.textContent).toBe(question);
        ui.$set({ card: invitation });
        await tick();
        expect(document.querySelector(".question")).toBeNull();
    });
    it("rejects a malformed check instead of offering Teach", async () => {
        send.mockResolvedValueOnce({ ...reviewed, cautions: "Aurora" });
        show(invitation);
        await tap("See what Scout gets");
        expect(button("Teach Scout")).toBeUndefined();
        expect(document.querySelector('[role="alert"]')).toBeTruthy();
        for (const cautions of [null, "Aurora", [1], [""], ["missing"]])
            expect(() => previewOf({ ...reviewed, cautions })).toThrow();
        expect(() => previewOf({ ...reviewed, review: null })).toThrow();
        expect(() => previewOf({ ...reviewed, marked: ["Aurora"] })).toThrow();
    });
    it("marks Arabic words in an Arabic review and waits for the explicit tap", async () => {
        const arabic = { ...reviewed, steps: "استخدم طريقة فجر", cautions: ["فجر"] };
        send.mockResolvedValueOnce(arabic);
        show({ ...invitation, learner: "سكاوت" }, true);
        await tap("ما الذي سيصل إلى سكاوت");
        expect(document.querySelector("mark")?.textContent).toBe("فجر");
        expect(button("علّم سكاوت")?.disabled).toBe(true);
        document.querySelector<HTMLInputElement>("input")!.click();
        await tick();
        await tap("علّم سكاوت");
        expect(send.mock.calls[1]).toEqual([
            { action: "teach", id: "invite", steps: arabic.steps, review: "bound", acknowledged: true },
        ]);
    });
    it("shows the exact public wording for a custom skill, keeping private descriptions off the receipt", async () => {
        const learned = {
            kind: "learned",
            id: "custom",
            title: "Private activity name",
            teacher: "Pip",
            teacherId: "pip",
            person: "Faris",
            steps,
            helpId: "receipt",
            thanked: false,
        } as const;
        show(learned);
        expect(document.body.textContent).toContain("Taught Moss a new skill");
        expect(document.body.textContent).not.toContain(learned.title);
        expect(document.body.textContent).not.toContain(steps);
        ui.$set({ ar: true, name: "موس", card: { ...learned, title: "A new skill" } });
        await tick();
        expect(document.body.textContent).toContain("علّم موس مهارة جديدة");
        ui.$set({
            ar: false,
            card: {
                kind: "credited",
                id: "thanks",
                person: "Faris",
                learner: "Scout",
                title: learned.title,
                brickThanks: 1,
                personThanks: 1,
            },
        });
        await tick();
        expect(document.body.textContent).toContain("Scout learned a new skill");
        expect(document.body.textContent).not.toContain(learned.title);
        expect(creditAction("مهارة جديدة", false)).toBe("a new skill");
        expect(creditAction("Check supplier invoices", false)).toBe("to check invoices");
    });
    it("shows the teacher the public line before Teach, with the checked name of an open skill", async () => {
        send.mockResolvedValueOnce({ ...approved, publicName: "Fold a paper crane" });
        show({ ...invitation, title: "Fold a paper crane", question: "How do you fold a paper crane?" });
        await tap("See what Scout gets");
        expect(document.querySelector('[data-testid="publicLine"]')?.textContent?.replace(/\s+/g, " ").trim()).toBe(
            "On the Brick page: Taught Scout to fold a paper crane"
        );
    });
    it("says a new skill in the public line when the name may not show, and names the five", async () => {
        const line = () =>
            document.querySelector('[data-testid="publicLine"]')?.textContent?.replace(/\s+/g, " ").trim();
        send.mockResolvedValueOnce({ ...approved, publicName: null });
        show({ ...invitation, title: "Email Rami" });
        await tap("See what Scout gets");
        expect(line()).toBe("On the Brick page: Taught Scout a new skill");
        ui.$destroy();
        document.body.innerHTML = "";
        send.mockResolvedValueOnce(approved);
        show(invitation);
        await tap("See what Scout gets");
        expect(line()).toBe("On the Brick page: Taught Scout to price a menu");
    });
    it("names a learned skill when the server sends its checked name", () => {
        const card = {
            kind: "credited",
            id: "thanks",
            person: "Faris",
            learner: "Scout",
            title: "A new skill",
            publicName: "Fold a paper crane",
            brickThanks: 1,
            personThanks: 1,
        } as const;
        show(card);
        expect(document.body.textContent?.replace(/\s+/g, " ")).toContain("Scout learned to fold a paper crane");
        expect(lessons({ cards: [card, { ...card, publicName: 7 }] })).toEqual([card]);
    });
});
