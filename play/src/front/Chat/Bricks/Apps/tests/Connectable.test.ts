import { describe, expect, it } from "vitest";
import type { MyApp } from "../Apps";
import {
    connectWaitsForList,
    isConnectedApp,
    listedTwinOf,
    matchesSearch,
    dollars,
    parseCatalog,
    parseInstant,
    parseReadyMade,
    toConnectAnother,
} from "../Connectable";

const mine = (over: Partial<MyApp> = {}): MyApp => ({
    id: "c1",
    name: "Gmail",
    authType: "oauth",
    source: "listed",
    connected: true,
    reconnectRequired: false,
    signInLostAt: null,
    connectedAt: "2026-11-10T09:00:00.000Z",
    lendable: false,
    kind: "mcp",
    keyLast4: null,
    keyMode: null,
    bricks: [],
    ...over,
});

const catalog = {
    apps: [
        { key: "notion", name: "Notion", blurb: "Notes and docs", icon: "brand-notion", connectionId: null },
        { key: "gmail", name: "Gmail", blurb: "Email", icon: "brand-gmail", connectionId: "c1" },
    ],
};

describe("what Connect another reads (#2001)", () => {
    it("reads the listed apps, with their one line and their connection", () => {
        expect(parseCatalog(catalog)).toEqual([
            { kind: "listed", key: "notion", name: "Notion", blurb: "Notes and docs", connectionId: null },
            { kind: "listed", key: "gmail", name: "Gmail", blurb: "Email", connectionId: "c1" },
        ]);
    });

    it("reads how an App added from Orbit is used: their own key, nothing to sign in to, what a use costs", () => {
        const read = parseCatalog({
            apps: [
                { key: "a", name: "A", needsKey: true, company: "Example Labs" },
                { key: "b", name: "B", noSignIn: true, paid: { fromMicros: 400000, toMicros: 900000 } },
                { key: "c", name: "C", needsKey: "yes", paid: { fromMicros: 0 } },
            ],
        });
        expect(read).toEqual([
            {
                kind: "listed",
                key: "a",
                name: "A",
                blurb: "",
                connectionId: null,
                needsKey: true,
                company: "Example Labs",
            },
            {
                kind: "listed",
                key: "b",
                name: "B",
                blurb: "",
                connectionId: null,
                noSignIn: true,
                paidFromMicros: 400000,
            },
            { kind: "listed", key: "c", name: "C", blurb: "", connectionId: null },
        ]);
        expect([dollars(400000), dollars(7000), dollars(12000000)]).toEqual(["$0.40", "$0.007", "$12"]);
    });

    it("reads the ready-made apps, which have no line", () => {
        expect(parseReadyMade({ apps: [{ key: "linear", name: "Linear", connectionId: null }] })).toEqual([
            { kind: "readyMade", key: "linear", name: "Linear", blurb: "", connectionId: null },
        ]);
    });

    it("refuses an answer that is not a list, and a list with one row it cannot read", () => {
        expect(parseCatalog(undefined)).toBeUndefined();
        expect(parseCatalog({ apps: "x" })).toBeUndefined();
        expect(parseCatalog({ apps: [{ key: "notion" }] })).toBeUndefined();
        expect(parseCatalog({ apps: [{ key: "notion", name: "Notion" }, 3] })).toBeUndefined();
    });
});

describe("which apps are connected", () => {
    it("counts an app whose sign-in is done, one that needs Reconnect, and one added by link", () => {
        expect(isConnectedApp(mine())).toBe(true);
        expect(isConnectedApp(mine({ connected: false, reconnectRequired: true }))).toBe(true);
        expect(isConnectedApp(mine({ connected: false, source: "link" }))).toBe(true);
    });

    it("does not count a listed app that was started and never signed in", () => {
        expect(isConnectedApp(mine({ connected: false }))).toBe(false);
    });
});

describe("Connect another", () => {
    const all = parseCatalog(catalog)!;

    it("leaves out an app that is already connected", () => {
        expect(toConnectAnother(all, [mine()]).map((app) => app.key)).toEqual(["notion"]);
    });

    it("keeps an app whose sign-in was never finished, so Connect starts it again", () => {
        expect(toConnectAnother(all, [mine({ connected: false })]).map((app) => app.key)).toEqual(["notion", "gmail"]);
    });

    it("shows an app of the same name once, as the first list has it", () => {
        const both = [
            ...all,
            { kind: "readyMade" as const, key: "gmail", name: "gmail", blurb: "", connectionId: null },
            { kind: "readyMade" as const, key: "linear", name: "Linear", blurb: "", connectionId: null },
        ];
        expect(toConnectAnother(both, []).map((app) => `${app.kind}:${app.key}`)).toEqual([
            "listed:notion",
            "listed:gmail",
            "readyMade:linear",
        ]);
    });

    it("keeps an official app whose name an app added by link also has", () => {
        const own = mine({ id: "c2", name: "Notion", source: "link" });
        expect(toConnectAnother(all, [own]).map((app) => app.key)).toEqual(["notion", "gmail"]);
    });

    it("leaves out a ready-made app that has the name of one already connected", () => {
        const ready = [
            { kind: "readyMade" as const, key: "google-mail", name: "Gmail", blurb: "", connectionId: null },
        ];
        expect(toConnectAnother(ready, [mine()])).toEqual([]);
    });
});

describe("Search apps", () => {
    it("matches a name or its line, in any case, and nothing typed matches everything", () => {
        expect(matchesSearch("DR", "Dropbox", "Your files")).toBe(true);
        expect(matchesSearch("files", "Dropbox", "Your files")).toBe(true);
        expect(matchesSearch("  ", "Dropbox")).toBe(true);
        expect(matchesSearch("slack", "Dropbox", "Your files")).toBe(false);
    });
});

describe("the Instant Apps (credits and grants)", () => {
    it("reads a name and one line for each, and nothing else", () => {
        expect(
            parseInstant({
                apps: [
                    {
                        key: "instant-video",
                        name: "Instant video",
                        blurb: "Make short videos",
                        price: 5,
                        provider: "x",
                    },
                ],
            })
        ).toEqual([{ key: "instant-video", name: "Instant video", blurb: "Make short videos" }]);
        expect(parseInstant({ apps: [{ key: "a", name: "A" }] })).toEqual([{ key: "a", name: "A", blurb: "" }]);
    });

    it("is nothing when the answer is not a list, and one unreadable row makes it unreadable", () => {
        expect(parseInstant(null)).toBeUndefined();
        expect(parseInstant({})).toBeUndefined();
        expect(parseInstant({ apps: [{ key: "a", name: "A" }, { name: "no key" }] })).toBeUndefined();
        expect(parseInstant({ apps: [] })).toEqual([]);
    });
});

describe("GitHub through Universe's own GitHub App, from the directory", () => {
    const github = { kind: "listed" as const, key: "github", name: "GitHub", blurb: "Code", connectionId: null };
    const notion = { kind: "listed" as const, key: "notion", name: "Notion", blurb: "Notes", connectionId: null };

    it("connects the directory's GitHub through Orbit's own GitHub row when Orbit lists one", () => {
        expect(listedTwinOf([notion, github], "github")).toBe(github);
    });

    it("leaves GitHub a ready-made App when Orbit's list has no GitHub (its own GitHub App is not set up) or was not read", () => {
        expect(listedTwinOf([notion], "github")).toBeUndefined();
        expect(listedTwinOf(undefined, "github")).toBeUndefined();
        expect(listedTwinOf([{ ...github, kind: "readyMade" }], "github")).toBeUndefined();
    });

    it("never changes how any other App connects, even one with the same key on Orbit's list", () => {
        expect(listedTwinOf([notion, github], "notion")).toBeUndefined();
        expect(listedTwinOf([notion, github], "slack")).toBeUndefined();
    });
});

describe("GitHub's Connect when Orbit's own list could not be read", () => {
    it("waits for the list for a person with no GitHub connection yet: nothing is started", () => {
        expect(connectWaitsForList(false, "github", null)).toBe(true);
        expect(connectWaitsForList(false, "github", undefined)).toBe(true);
        expect(connectWaitsForList(false, "github", "")).toBe(true);
    });

    it("connects as before once the list was read, whether it has Universe's own GitHub or not", () => {
        // listedTwinOf then decides the way: Orbit's own GitHub when the list has it, the ready-made one when it has not
        expect(connectWaitsForList(true, "github", null)).toBe(false);
    });

    it("signs an older GitHub connection in again, and connects every other App, whatever the list", () => {
        expect(connectWaitsForList(false, "github", "old")).toBe(false);
        expect(connectWaitsForList(false, "slack", null)).toBe(false);
        expect(connectWaitsForList(false, "notion", null)).toBe(false);
    });
});
