import { describe, expect, it, vi } from "vitest";
import { gameLink, latestPage, parsePage, roomPath, type Page } from "./model";
import { words } from "./words";

const base: Page = {
    id: "scout",
    own: false,
    name: "Scout",
    description: null,
    ownerName: "Noor",
    since: "2026-03-01T12:00:00Z",
    thanks: 0,
    people: 0,
    madeCount: 0,
    work: [{ id: "winter", title: "Winter menu", version: 4, kind: "page", picture: "https://art.invalid/winter" }],
    skills: [],
    helped: [],
};

describe("a Brick's page", () => {
    it("keeps only a link to the game, without membership or the current room", () => {
        expect(gameLink("https://game.invalid/@/private/world/room?invite=example#seat", "scout&name=fake")).toBe(
            "https://game.invalid/?brickPage=scout%26name%3Dfake"
        );
        expect(roomPath("https://elsewhere.invalid/@/a/b/c", "https://game.invalid")).toBeUndefined();
        expect(roomPath("/@/a/b/c", "https://game.invalid")).toBe("/@/a/b/c");
        expect(roomPath("/not-a-room", "https://game.invalid")).toBeUndefined();
    });
    it("rejects mismatched replies and keeps an earlier Orbit's missing entry out of the card", () => {
        expect(() => parsePage({}, "scout")).toThrow();
        expect(() => parsePage({ page: base }, "moss")).toThrow();
        expect(parsePage({ page: null }, "scout")).toBeNull();
    });
    it("drops hidden and unexchanged skills, and keeps hidden lines only for the owner", () => {
        const page = {
            ...base,
            skills: [
                { id: "a", topic: "invoice-check", taught: 0 },
                { id: "b", topic: "price-menu", from: "Moss", hidden: true },
            ],
            helped: [{ id: "c", kind: "page", when: base.since, person: "Dana", hidden: true }],
        };
        expect(parsePage({ page }, base.id)).toEqual(base);
        const mine = parsePage({ page: { ...page, own: true, visibility: "friends" } }, base.id);
        expect(mine?.skills.map((s) => s.id)).toEqual(["b"]);
        expect(mine?.helped.map((h) => h.id)).toEqual(["c"]);
    });
    it("treats an empty visitor page like a refused one and never offers a draft version", () => {
        const empty = { ...base, madeBy: "Pip", madeCount: 1, work: [{ ...base.work[0], version: 0 }] };
        expect(parsePage({ page: empty }, "scout")).toBeNull();
        expect(parsePage({ page: { ...empty, own: true, visibility: "onlyMe" } }, "scout")?.work).toEqual([]);
    });
    it("never restores a stale title or picture after a newer read revoked the page", async () => {
        const view = latestPage();
        const accept = vi.fn();
        const fail = vi.fn();
        let finish!: (page: Page) => void;
        const old = view.read(
            () =>
                new Promise<Page>((resolve) => {
                    finish = resolve;
                }),
            accept,
            fail
        );
        await view.read(() => Promise.resolve(null), accept, fail);
        finish(base);
        await old;
        expect(accept.mock.calls).toEqual([[null]]);
        expect(fail).not.toHaveBeenCalled();
    });
    it("dismisses outstanding reads on account change or close", async () => {
        const view = latestPage();
        const accept = vi.fn();
        const active = view.read(() => Promise.resolve(base), accept, vi.fn());
        view.stop();
        await active;
        expect(accept).not.toHaveBeenCalled();
    });
    it("shows a generic credit for an open-ended skill without publishing the question", () => {
        const custom = {
            id: "credit",
            kind: "skill",
            topic: "custom",
            learner: "Pip",
            person: "Sky",
            when: base.since,
        } as const;
        const page = { ...base, helped: [custom, { ...custom, topic: "A private question" }] };
        expect(parsePage({ page }, base.id)?.helped).toEqual([custom]);
        expect(words("en").helpTitle(custom)).toBe("Taught \u2068Pip\u2069 a new skill");
        expect(words("ar").helpTitle(custom)).toBe("علّم \u2068Pip\u2069 مهارة جديدة");
    });
    it("uses the approved sentence per skill, Arabic direction and English fallback", () => {
        const text = words("fr-FR");
        expect(text.itsPage).toBe("Its page");
        expect(text.skillTitle({ id: "a", topic: "invoice-check", taught: 2 })).toBe("Checks supplier invoices");
        const arabic = words("ar-SA");
        expect(arabic.rtl).toBe(true);
        expect(arabic.good).toBe("يجيد");
        expect(arabic.skillTitle({ id: "b", topic: "price-menu", from: "Moss" })).toBe("تسعير قائمة الطعام");
    });
    it("names a skill outside the five when the server gives its checked name", () => {
        const skill = { id: "taught:custom:x", topic: "custom", title: "Fold a paper crane", taught: 1 } as const;
        const line = {
            id: "credit",
            kind: "skill",
            topic: "custom",
            title: "Fold a paper crane",
            learner: "Scout",
            person: "Sky",
            when: base.since,
        } as const;
        const page = { ...base, skills: [skill, { ...skill, id: "bad", title: 7 }], helped: [line] };
        expect(parsePage({ page }, base.id)?.skills).toEqual([skill]);
        expect(words("en").skillTitle(skill)).toBe("Folds a paper crane");
        expect(words("en").helpTitle(line)).toBe("Taught \u2068Scout\u2069 to fold a paper crane");
        expect(words("en").skillTitle({ ...skill, title: "Paper crane folding" })).toBe("Paper crane folding");
        expect(words("en").helpTitle({ ...line, title: "Paper crane folding" })).toBe(
            "Taught \u2068Scout\u2069 a skill: \u2068Paper crane folding\u2069"
        );
        expect(words("ar-SA").skillTitle({ ...skill, title: "طي طائر ورقي" })).toBe("طي طائر ورقي");
    });
});
