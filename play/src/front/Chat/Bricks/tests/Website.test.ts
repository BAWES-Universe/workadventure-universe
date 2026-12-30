import { get } from "svelte/store";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const game = vi.hoisted(() => ({
    getBrickWebsite: vi.fn<(brickId: string) => Promise<unknown>>(),
    saveBrickWebsite: vi.fn<(brickId: string, change: object) => Promise<unknown>>(),
    checkBrickWebsiteSite: vi.fn<(brickId: string, site: string) => Promise<unknown>>(),
    askBrickWebsiteReplies: vi.fn<(brickId: string, lang: string) => Promise<unknown>>(),
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import LL, { setLocale } from "../../../../i18n/i18n-svelte";
import {
    ago,
    brickWebsite,
    chatsBrief,
    forgetBrickWebsites,
    isLink,
    lines,
    saveProblem,
    websiteBrief,
    wholeNumber,
    type WebsiteView,
} from "../Website";

const websiteView = (over: Partial<WebsiteView> = {}): WebsiteView => ({
    brick: { id: "b1", name: "Lumen" },
    saved: true,
    snippet: '<script async src="https://orbit.example/brick.js"\n  data-brick="pub_1"></script>',
    sites: [
        { site: "https://a.example", host: "a.example", check: { found: true, at: "2026-12-23T10:00:00.000Z" } },
        { site: "https://help.a.example", host: "help.a.example", check: null },
    ],
    companyName: "",
    defaultCompanyName: "Sam",
    hello: "",
    questions: [],
    linkLabel: "",
    linkUrl: "",
    instructions: "",
    notes: [],
    pages: [],
    privacyUrl: "",
    filesOn: false,
    payer: "universe-ai",
    keyId: null,
    keys: [],
    perVisitorReplies: 20,
    perVisitorSeconds: 240,
    totalReplies: null,
    totalHours: null,
    fileMbPerVisitor: null,
    fileMbTotal: null,
    keepMonths: 12,
    problem: null,
    allowance: { out: false, resetsAt: null, asked: false },
    chats: { total: 0, asking: 0 },
    ...over,
});

const refused = (status: number, code?: string) => Object.assign(new Error("refused"), { status, code });

beforeAll(() => {
    loadLocale("en-US");
    setLocale("en-US");
});

describe("the two rows' lines (item 73)", () => {
    const brief = (over: Partial<WebsiteView>) => websiteBrief("ready", websiteView(over), "Lumen", get(LL));

    it("says on how many sites the bubble was found", () => {
        expect(brief({})).toBe("On 1 of 2 sites");
        expect(brief({ sites: [] })).toBe("Not on a site yet");
    });

    it("says why visitors are not answered", () => {
        expect(brief({ allowance: { out: true, resetsAt: null, asked: false } })).toBe(
            "Can't answer visitors · allowance used up"
        );
        // The owner's own key pays: Universe AI's allowance does not stop the Brick
        expect(brief({ payer: "own-key", allowance: { out: true, resetsAt: null, asked: false } })).not.toBe(
            "Can't answer visitors · allowance used up"
        );
        expect(brief({ payer: null, problem: "no-payer" })).toBe("Can't answer visitors · pick who pays");
        expect(brief({ problem: "no-key" })).toBe("Can't answer visitors · no key");
        expect(brief({ problem: "off" })).toBe("Hidden on your sites while Lumen is off");
    });

    it("counts the chats, and first those that ask for a person", () => {
        const chats = (total: number, asking: number) =>
            chatsBrief("ready", websiteView({ chats: { total, asking } }), get(LL));
        expect(chats(0, 0)).toBe("None yet");
        expect(chats(3, 0)).toBe("3 chats");
        expect(chats(3, 1)).toBe("1 asks for a person");
        expect(chats(3, 2)).toBe("2 ask for a person");
    });
});

describe("what the owner types", () => {
    it("takes whole numbers in range and https links only", () => {
        expect(wholeNumber("12", 120)).toBe(12);
        for (const wrong of ["", "0", "1.5", "121", "x"]) expect(wholeNumber(wrong, 120)).toBeNull();
        expect(isLink("")).toBe(true);
        expect(isLink("https://a.example/privacy")).toBe(true);
        expect(isLink("http://a.example")).toBe(false);
        expect(isLink("javascript:alert(1)")).toBe(false);
        expect(lines(" one \n\n two ")).toEqual(["one", "two"]);
    });

    it("says how long ago in the person's language", () => {
        const now = Date.parse("2026-12-23T10:03:00.000Z");
        expect(ago("2026-12-23T10:00:00.000Z", now, "en-US")).toContain("3 min");
        expect(ago("2026-12-22T09:00:00.000Z", now, "en-US")).toBe("yesterday");
        expect(ago("not a date", now, "en-US")).toBe("");
    });

    it("says Orbit's reason for a refused change where the game knows it", () => {
        expect(saveProblem(refused(400, "page_not_yours"), get(LL))).toContain("Add the page's site");
        expect(saveProblem(refused(500), get(LL))).toBe("That wasn't saved. Try again.");
    });
});

describe("a Brick's website", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        forgetBrickWebsites();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });

    it("is one for the rows and the screens, and shows nothing for an Orbit without it", async () => {
        game.getBrickWebsite.mockRejectedValueOnce(refused(404));
        const website = brickWebsite("b1");
        expect(brickWebsite("b1")).toBe(website);
        await website.load();
        expect(get(website.data)).toEqual({ state: "hidden", view: null });
    });

    it("keeps what a save answered when a slower read answers after it", async () => {
        let answer: (value: unknown) => void = () => undefined;
        game.getBrickWebsite.mockReturnValueOnce(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        game.saveBrickWebsite.mockResolvedValueOnce(websiteView({ keepMonths: 3 }));
        const website = brickWebsite("b1");
        const reading = website.load();
        await website.save({ keepMonths: 3 });
        answer(websiteView({ keepMonths: 12 }));
        await reading;
        expect(get(website.data).view?.keepMonths).toBe(3);
    });

    it("reads again when 'Ask for more' finds the replies are not used up any more", async () => {
        game.askBrickWebsiteReplies.mockRejectedValueOnce(refused(409, "not_used_up"));
        game.getBrickWebsite.mockResolvedValueOnce(websiteView());
        await brickWebsite("b1").askForMore("en");
        expect(game.getBrickWebsite).toHaveBeenCalledTimes(1);
        game.askBrickWebsiteReplies.mockRejectedValueOnce(refused(503));
        await expect(brickWebsite("b1").askForMore("en")).rejects.toThrow("refused");
    });
});

describe("a read that crosses a save", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        forgetBrickWebsites();
    });

    it("does not hide what was saved, and is asked again once the save is done", async () => {
        const website = brickWebsite("b1");
        let finishSave: (view: WebsiteView) => void = () => {};
        game.saveBrickWebsite.mockReturnValue(
            new Promise((resolve) => {
                finishSave = resolve;
            })
        );
        game.getBrickWebsite.mockResolvedValueOnce(websiteView({ companyName: "before" }));
        const saving = website.save({ companyName: "after" });
        await website.load();
        expect(get(website.data).view).toBeNull();
        game.getBrickWebsite.mockResolvedValueOnce(websiteView({ companyName: "after", hello: "checked" }));
        finishSave(websiteView({ companyName: "after" }));
        await saving;
        await vi.waitFor(() => expect(get(website.data).view?.hello).toBe("checked"));
        expect(get(website.data).view?.companyName).toBe("after");
        expect(game.getBrickWebsite).toHaveBeenCalledTimes(2);
    });

    it("reads what Orbit holds after two saves crossed, once both are done", async () => {
        const answers: ((view: WebsiteView) => void)[] = [];
        game.saveBrickWebsite.mockImplementation(
            () =>
                new Promise((resolve) => {
                    answers.push(resolve);
                })
        );
        game.getBrickWebsite.mockResolvedValue(websiteView({ hello: "both", keepMonths: 3 }));
        const website = brickWebsite("b1");
        const first = website.save({ hello: "both" });
        const second = website.save({ keepMonths: 3 });
        answers[1](websiteView({ keepMonths: 3 }));
        await second;
        expect(game.getBrickWebsite).not.toHaveBeenCalled();
        answers[0](websiteView({ hello: "both" }));
        await first;
        await vi.waitFor(() => expect(get(website.data).view).toMatchObject({ hello: "both", keepMonths: 3 }));
        expect(game.getBrickWebsite).toHaveBeenCalledTimes(1);
    });
});
