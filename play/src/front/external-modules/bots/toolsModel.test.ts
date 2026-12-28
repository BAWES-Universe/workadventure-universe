import { describe, expect, it } from "vitest";
import {
    briefNames,
    choicesFor,
    effectiveOf,
    rowChoice,
    rowOf,
    headingOf,
    readAllowedMore,
    readBotToolSettings,
    readServerTools,
    searchTools,
    toolLabel,
    type ServerTool,
    type ServerTools,
} from "./toolsModel";

const tool = (over: Partial<ServerTool> & { id: string; name: string }): ServerTool => ({
    setting: null,
    title: null,
    description: null,
    suggestedHeading: null,
    suggestionSource: null,
    heading: null,
    state: "notConfirmedYet",
    confirmedBy: null,
    movedBy: null,
    ...over,
});

const tools: ServerTool[] = [
    tool({
        id: "1",
        name: "list_issues",
        title: "List issues",
        suggestedHeading: "looksUp",
        suggestionSource: "server",
    }),
    tool({
        id: "2",
        name: "get_issue",
        title: "Get issue",
        suggestedHeading: "looksUp",
        suggestionSource: "server",
        state: "confirmed",
    }),
    tool({
        id: "3",
        name: "save_comment",
        title: "Save comment",
        description: "Add a comment to an issue",
        suggestedHeading: "changesThings",
        suggestionSource: "description",
    }),
    tool({
        id: "4",
        name: "delete_comment",
        suggestedHeading: "changesThings",
        suggestionSource: "server",
        heading: "deletesOrSends",
        state: "confirmed",
        confirmedBy: "Sara",
        movedBy: "Sara",
    }),
    tool({ id: "5", name: "mystery" }),
];

describe("the bot page's tool headings (game #1655, Orbit #738)", () => {
    it("reads Orbit's answer, with defaults for anything it leaves out", () => {
        const read = readServerTools({
            serverId: "s1",
            state: "confirmed",
            policyRevision: 7,
            settings: { looksUp: "off", changesThings: "nonsense" },
            tools: [
                {
                    id: "t1",
                    name: "save_issue",
                    title: "Save issue",
                    suggestedHeading: "changesThings",
                    suggestionSource: "server",
                    heading: null,
                    state: "confirmed",
                    confirmedBy: { name: "Sara" },
                    movedBy: null,
                },
                { nonsense: true },
            ],
        });
        expect(read.state).toBe("confirmed");
        expect(read.policyRevision).toBe(7);
        expect(read.settings).toEqual({
            looksUp: "off",
            makesNew: "rightAway",
            changesThings: "asksFirst",
            deletesOrSends: "asksFirst",
        });
        expect(read.tools).toHaveLength(1);
        expect(read.tools[0]).toMatchObject({ name: "save_issue", confirmedBy: "Sara", movedBy: null });
        expect(() => readServerTools({})).toThrow();
    });

    it("reads whether the list is cut and how many tools the server has (Orbit #801)", () => {
        const many = Array.from({ length: 500 }, (_, i) => ({ id: `t${i}`, name: `tool_${i}` }));
        const read = (extra: object, tools: object[] = many) => readServerTools({ serverId: "s1", tools, ...extra });
        expect(read({ truncated: true, totalSeen: 731 })).toMatchObject({ truncated: true, totalSeen: 731 });
        expect(read({ truncated: true, totalSeen: null })).toMatchObject({ truncated: true, totalSeen: null });
        // An older Orbit sends neither field, so the list reads as whole
        expect(read({})).toMatchObject({ truncated: false, totalSeen: null });
        // A count with no cut, or a count that is not more than what is listed, cannot be right: it reads as not known
        expect(read({ truncated: false, totalSeen: 731 })).toMatchObject({ truncated: false, totalSeen: null });
        expect(read({ truncated: true, totalSeen: 500 })).toMatchObject({ truncated: true, totalSeen: null });
        expect(read({ truncated: true, totalSeen: 731.5 })).toMatchObject({ truncated: true, totalSeen: null });
        expect(read({ truncated: "yes", totalSeen: "731" })).toMatchObject({ truncated: false, totalSeen: null });
    });

    it("keeps a suggestion's source only when there is a suggestion", () => {
        const read = readServerTools({
            serverId: "s1",
            tools: [{ id: "t1", name: "x", suggestionSource: "server" }],
        });
        expect(read.tools[0].suggestionSource).toBeNull();
        expect(read.state).toBe("notConfirmedYet");
    });

    it("reads the bot's asking settings, with Orbit's defaults and no limit as null", () => {
        expect(readBotToolSettings({})).toEqual({
            askBeforeMaking: 5,
            askWhichWay: "rarely",
            cardWaitMinutes: 10,
            allowMoreIdleMinutes: 60,
            allowMoreMaxMinutes: 480,
        });
        expect(readBotToolSettings({ askBeforeMaking: null, askWhichWay: "never", cardWaitMinutes: 30 })).toEqual({
            askBeforeMaking: null,
            askWhichWay: "never",
            cardWaitMinutes: 30,
            allowMoreIdleMinutes: 60,
            allowMoreMaxMinutes: 480,
        });
        expect(readBotToolSettings({ askWhichWay: "sometimes" }).askWhichWay).toBe("rarely");
        expect(readBotToolSettings({ allowMoreIdleMinutes: 120, allowMoreMaxMinutes: 1440 })).toMatchObject({
            allowMoreIdleMinutes: 120,
            allowMoreMaxMinutes: 1440,
        });
        expect(readBotToolSettings({ allowMoreIdleMinutes: "soon" }).allowMoreIdleMinutes).toBe(60);
    });

    it("reads who is allowed more right now: a name or nothing, the tool's title, and only places and choices as words", () => {
        const rows = readAllowedMore({
            grants: [
                {
                    id: "g1",
                    requesterKey: "u1",
                    person: { name: " Khalid ", isGuest: false },
                    toolName: "create_issue",
                    toolTitle: "Create issue",
                    scope: {
                        fixed: { team: "WEB", dryRun: false, labels: ["x"], nested: { a: 1 } },
                        varies: ["title"],
                    },
                },
                {
                    id: "g2",
                    person: { name: null, isGuest: true },
                    toolName: "send_note",
                    scope: { fixed: {}, varies: [] },
                },
                { id: "g3" },
                "nonsense",
            ],
        });
        expect(rows).toEqual([
            { id: "g1", name: "Khalid", isGuest: false, tool: "Create issue", fixed: "WEB · false" },
            { id: "g2", name: null, isGuest: true, tool: "send_note", fixed: "" },
        ]);
        expect(readAllowedMore(null)).toEqual([]);
        expect(readAllowedMore({ grants: "no" })).toEqual([]);
    });

    it("files a tool under its row: what Orbit says, else by its heading, and Send or post with none", () => {
        expect(headingOf(tools[0])).toBe("looksUp");
        expect(rowOf(tools[0])).toBe("looksUp");
        expect(rowOf(tools[3])).toBe("sendOrPost");
        expect(rowOf(tools[4])).toBe("sendOrPost");
        expect(rowOf({ ...tools[3], row: "payOrDelete" })).toBe("payOrDelete");
    });

    const list = (over: Partial<ServerTools>, ...of: ServerTool[]): ServerTools => ({
        serverId: "s1",
        kind: "tools",
        state: "confirmed",
        policyRevision: 1,
        settings: {
            looksUp: "rightAway",
            makesNew: "rightAway",
            changesThings: "asksFirst",
            deletesOrSends: "rightAway",
        },
        tools: of,
        truncated: false,
        totalSeen: null,
        ...over,
    });

    it("says what the Brick really does: a tap is never Always, and an unconfirmed tool always asks", () => {
        const look = tool({ id: "a", name: "a", heading: "looksUp", state: "confirmed" });
        const pay = tool({ id: "b", name: "b", heading: "deletesOrSends", state: "confirmed", tap: true });
        const unconfirmed = { ...look, state: "notConfirmedYet" as const };
        expect(effectiveOf(look, list({}, look))).toBe("rightAway");
        expect(effectiveOf(pay, list({}, pay))).toBe("asksFirst");
        expect(effectiveOf({ ...pay, setting: "off" }, list({}, pay))).toBe("off");
        expect(effectiveOf(unconfirmed, list({}, unconfirmed))).toBe("asksFirst");
        expect(effectiveOf(unconfirmed, list({ state: "notCheckedYet" }, unconfirmed))).toBe("rightAway");
        expect(choicesFor([pay], list({}, pay))).toEqual(["asksFirst", "off"]);
        expect(choicesFor([unconfirmed], list({}, unconfirmed))).toEqual(["asksFirst", "off"]);
        expect(choicesFor([look], list({}, look))).toEqual(["asksFirst", "rightAway", "off"]);
    });

    it("gives a row one choice, Mixed when its actions differ, and none when it is empty", () => {
        const one = tool({ id: "a", name: "a", heading: "looksUp", state: "confirmed" });
        const two = { ...one, id: "b", setting: "off" as const };
        expect(rowChoice(list({}, one), "looksUp")).toBe("rightAway");
        expect(rowChoice(list({}, one, two), "looksUp")).toBe("mixed");
        expect(rowChoice(list({}, one), "makesNew")).toBeNull();
    });

    it("names a tool by its own title, else its name", () => {
        expect(toolLabel(tools[0])).toBe("List issues");
        expect(toolLabel(tools[3])).toBe("delete_comment");
    });

    it("lists the first three names and how many more", () => {
        expect(briefNames(tools)).toEqual({ names: ["List issues", "Get issue", "Save comment"], more: 2 });
        expect(briefNames(tools.slice(0, 2))).toEqual({ names: ["List issues", "Get issue"], more: 0 });
    });

    it("finds tools by title, name or description, and finds none for an empty search", () => {
        expect(searchTools(tools, "comment").map((t) => t.id)).toEqual(["3", "4"]);
        expect(searchTools(tools, "  ISSUE ").map((t) => t.id)).toEqual(["1", "2", "3"]);
        expect(searchTools(tools, "")).toEqual([]);
        expect(searchTools(tools, "zzz")).toEqual([]);
    });
});
