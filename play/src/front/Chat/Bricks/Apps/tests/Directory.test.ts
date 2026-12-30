import { describe, expect, it } from "vitest";
import {
    badgeOf,
    chipsOf,
    fieldsBody,
    formatCount,
    keyProblemOf,
    letterOf,
    missingFields,
    parseAsks,
    parseDirectoryDetail,
    parseDirectoryGroups,
    parseDirectoryPage,
    parseNameAsk,
    readyAsks,
    searchWord,
    tintOf,
    totalActions,
    type KeyField,
} from "../Directory";

const row = (over: Record<string, unknown> = {}) => ({
    key: "buffer",
    name: "Buffer",
    blurb: "Plan and publish posts on your channels",
    groups: ["social"],
    connect: "setup",
    logo: "/api/me/apps/logo/buffer",
    actions: 11,
    connectionId: null,
    asked: false,
    ...over,
});

describe("reading the directory", () => {
    it("reads a page of Apps, with the total and where the next page starts", () => {
        const page = parseDirectoryPage({
            total: 2141,
            apps: [row(), row({ key: "canva", name: "Canva", connect: "signIn" })],
            nextCursor: "50",
        });
        expect(page?.total).toBe(2141);
        expect(page?.apps.map((app) => app.key)).toEqual(["buffer", "canva"]);
        expect(page?.nextCursor).toBe("50");
        expect(parseDirectoryPage({ total: 1, apps: [row()], nextCursor: null })?.nextCursor).toBeNull();
    });

    it("refuses a page with one row it cannot read, rather than hiding an App", () => {
        expect(parseDirectoryPage({ total: 2, apps: [row(), { key: "x" }], nextCursor: null })).toBeUndefined();
        expect(parseDirectoryPage({ total: 1, apps: [row({ connect: "other" })], nextCursor: null })).toBeUndefined();
        expect(parseDirectoryPage({ apps: [] })).toBeUndefined();
        expect(parseDirectoryPage(null)).toBeUndefined();
    });

    it("keeps only Orbit's own logo route as a logo", () => {
        expect(parseDirectoryPage({ total: 1, apps: [row()], nextCursor: null })?.apps[0].logo).toBe(
            "/api/me/apps/logo/buffer"
        );
        for (const logo of [
            "https://logos.example.com/b.png",
            "//evil.example.com/x",
            "/api/me/apps/logo/",
            "javascript:alert(1)",
            5,
            null,
        ]) {
            expect(parseDirectoryPage({ total: 1, apps: [row({ logo })], nextCursor: null })?.apps[0].logo).toBeNull();
        }
    });

    it("reads the groups with their counts and the popular Apps", () => {
        const groups = parseDirectoryGroups({
            total: 2141,
            groups: [{ key: "social", name: "Social media", count: 51 }],
            popular: [row()],
        });
        expect(groups?.groups).toEqual([{ key: "social", name: "Social media", count: 51 }]);
        expect(groups?.popular).toHaveLength(1);
        expect(parseDirectoryGroups({ total: 1, groups: [{ key: "x" }], popular: [] })).toBeUndefined();
    });

    it("makes the chips: All with the total, Popular, then every group", () => {
        const chips = chipsOf(
            parseDirectoryGroups({
                total: 2141,
                groups: [{ key: "social", name: "Social media", count: 51 }],
                popular: [],
            })
        );
        expect(chips).toEqual([
            { key: "all", name: null, count: 2141 },
            { key: "popular", name: null, count: null },
            { key: "social", name: "Social media", count: 51 },
        ]);
        expect(chipsOf(undefined).map((chip) => chip.key)).toEqual(["all", "popular"]);
    });

    it("reads an App's page: counts under the four headings, sample actions, key fields and a guide that is a plain https address", () => {
        const detail = parseDirectoryDetail({
            ...row({ connect: "key", key: "telegram", name: "Telegram" }),
            description: "Send and read messages",
            actionsByHeading: { looksUp: 5, makesNew: 2, changesThings: 2, deletesOrSends: 3 },
            sampleActions: [
                { name: "Publish a post", heading: "makesNew" },
                { name: "Odd one", heading: "unknown" },
            ],
            keyFields: [
                { name: "bot_token", label: "Telegram bot key", secret: true, required: true, hint: "12345:abc" },
            ],
            guideUrl: "https://core.telegram.org/bots#how-do-i-create-a-bot",
        });
        expect(detail?.actionsByHeading).toEqual({ looksUp: 5, makesNew: 2, changesThings: 2, deletesOrSends: 3 });
        expect(totalActions(detail?.actionsByHeading ?? null)).toBe(12);
        expect(detail?.sampleActions).toEqual([{ name: "Publish a post", heading: "makesNew" }]);
        expect(detail?.keyFields?.[0]).toEqual({
            name: "bot_token",
            label: "Telegram bot key",
            secret: true,
            required: true,
            hint: "12345:abc",
        });
        expect(detail?.guideUrl).toBe("https://core.telegram.org/bots#how-do-i-create-a-bot");
        const unsafe = parseDirectoryDetail({
            ...row(),
            description: "x",
            actionsByHeading: null,
            sampleActions: [],
            keyFields: null,
            guideUrl: "http://x.example.com",
        });
        expect(unsafe?.guideUrl).toBeNull();
        expect(unsafe?.actionsByHeading).toBeNull();
        expect(unsafe?.keyFields).toBeNull();
    });

    it("treats a key field that cannot be read as no form at all, never a form that lacks what the App needs", () => {
        const detail = parseDirectoryDetail({
            ...row({ connect: "key" }),
            keyFields: [{ name: "a" }, { label: "no name" }],
        });
        expect(detail?.keyFields).toBeNull();
    });

    it("reads the Apps asked for, and which are ready", () => {
        const asks = parseAsks({
            asks: [
                { key: "buffer", name: "Buffer", readyAt: "2026-12-02T10:00:00.000Z" },
                { key: "x", name: "X", readyAt: null },
            ],
        });
        expect(readyAsks(asks ?? []).map((ask) => ask.key)).toEqual(["buffer"]);
        expect(parseAsks({ asks: [{ name: "No key" }] })).toBeUndefined();
        expect(parseAsks({ asks: [{ key: "k", name: "K", readyAt: "not a date" }] })?.[0].readyAt).toBeNull();
    });
});

describe("badges", () => {
    it("says how each kind of App connects", () => {
        expect(badgeOf({ connect: "signIn", asked: false }, false)).toBe("signIn");
        expect(badgeOf({ connect: "key", asked: false }, false)).toBe("key");
        expect(badgeOf({ connect: "none", asked: false }, false)).toBe("none");
        expect(badgeOf({ connect: "setup", asked: false }, false)).toBe("setup");
    });

    it("says Asked only for an App that needs setup and was asked for, and Connected over everything", () => {
        expect(badgeOf({ connect: "setup", asked: true }, false)).toBe("asked");
        expect(badgeOf({ connect: "signIn", asked: true }, false)).toBe("signIn");
        for (const connect of ["none", "signIn", "key", "setup"] as const)
            expect(badgeOf({ connect, asked: true }, true)).toBe("connected");
    });
});

describe("words and tiles", () => {
    it("formats the count and the typed word", () => {
        expect(formatCount(2141)).toBe("2,141");
        expect(searchWord("  acme   crm ")).toBe("acme crm");
        expect(searchWord("   ")).toBe("");
        expect(searchWord("x".repeat(300))).toHaveLength(100);
    });

    it("draws the first letter, in a steady colour", () => {
        expect(letterOf("buffer")).toBe("B");
        expect(letterOf("  Ünal")).toBe("Ü");
        expect(letterOf("")).toBe("?");
        expect(tintOf("Buffer")).toBe(tintOf("buffer"));
    });
});

describe("the key form", () => {
    const fields: KeyField[] = [
        { name: "token", label: "Token", secret: true, required: true, hint: null },
        { name: "site", label: "Site", secret: false, required: false, hint: null },
        { name: "user", label: "User", secret: false, required: true, hint: null },
    ];

    it("lists the required fields that are empty or only spaces", () => {
        expect(missingFields(fields, {})).toEqual(["token", "user"]);
        expect(missingFields(fields, { token: "  ", user: "me" })).toEqual(["token"]);
        expect(missingFields(fields, { token: "t", user: "u" })).toEqual([]);
    });

    it("sends the fields that hold something, trimmed, and nothing for an empty optional one", () => {
        expect(fieldsBody(fields, { token: " t ", site: "", user: "u", extra: "ignored" })).toEqual({
            token: "t",
            user: "u",
        });
    });

    it("says what went wrong from what Orbit answered, never from the key", () => {
        expect(keyProblemOf({ status: 422 })).toBe("refused");
        expect(keyProblemOf({ status: 400 })).toBe("missing");
        expect(keyProblemOf({ status: 503 })).toBe("unavailable");
        expect(keyProblemOf({ status: 409 })).toBe("setup");
        // No answer from Orbit: it may have saved what was sent, so "Nothing was saved" is not said
        expect(keyProblemOf(new Error("network"))).toBe("unavailable");
        expect(keyProblemOf(null)).toBe("unavailable");
        expect(keyProblemOf({ status: 502 })).toBe("unavailable");
        expect(keyProblemOf({ status: 504 })).toBe("unavailable");
        expect(keyProblemOf({ status: 500 })).toBe("failed");
    });
});

describe("every action of an App, and the answer to asking for a name", () => {
    const detail = (over: Record<string, unknown> = {}) => ({ ...row(), description: "x", ...over });

    it("reads allActions and cut, and treats a missing or empty list as not sent", () => {
        expect(parseDirectoryDetail(detail())).toMatchObject({ allActions: null, allActionsCut: false });
        expect(parseDirectoryDetail(detail({ allActions: [] }))).toMatchObject({ allActions: null });
        const all = parseDirectoryDetail(
            detail({
                allActions: [
                    { name: "A", heading: "looksUp" },
                    { name: "B", heading: "nope" },
                    { name: "C", heading: "makesNew" },
                ],
                cut: true,
            })
        );
        expect(all?.allActions).toEqual([
            { name: "A", heading: "looksUp" },
            { name: "C", heading: "makesNew" },
        ]);
        expect(all?.allActionsCut).toBe(true);
    });

    it("says an ask was counted, or names the App that is on the list already", () => {
        expect(parseNameAsk({ asked: true })).toEqual({ asked: true });
        expect(parseNameAsk(null)).toEqual({ asked: true });
        expect(parseNameAsk({ asked: false, key: "buffer" })).toEqual({ asked: false, key: "buffer" });
        // No key to open: it is read as counted, never as a dead end
        expect(parseNameAsk({ asked: false })).toEqual({ asked: true });
    });
});
