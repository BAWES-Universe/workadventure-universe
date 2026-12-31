/**
 * What a bot may do with each tool of an MCP server (game #1655, Orbit #738). Tools sit under four headings by what
 * they do; each heading has one choice per server (Right away, Asks first or Off); a tool is only a suggestion until
 * someone who manages the bot confirms it. Orbit keeps all of it; this reads Orbit's answers for the bot page's Tools
 * screens and never decides anything itself.
 */
import type { McpServer } from "./services/BotApiService";

export const HEADINGS = ["looksUp", "makesNew", "changesThings", "deletesOrSends"] as const;
export type Heading = (typeof HEADINGS)[number];

export const SETTINGS = ["rightAway", "asksFirst", "off"] as const;
export type Setting = (typeof SETTINGS)[number];
/** The same three choices in the order Apps shows them: Ask, Do, Ignore */
export const APP_SETTINGS: readonly Setting[] = ["asksFirst", "rightAway", "off"];

/** The App page's five rows. Two share a stored heading: deletesOrSends is "Send or post", and what pays or deletes for good. */
export const ROWS = ["looksUp", "makesNew", "changesThings", "sendOrPost", "payOrDelete"] as const;
export type Row = (typeof ROWS)[number];
/** Paying or deleting for good is a tap on the card, or never: there is no Always for it */
export type PayDelete = "asksFirst" | "off";

export type SuggestionSource = "server" | "description" | "builtIn";
/** Not checked yet: an old server that works as it did. Not confirmed yet: tools wait. Confirmed: every tool is. */
export type ToolsState = "notCheckedYet" | "notConfirmedYet" | "confirmed";

export interface ServerTool {
    id: string;
    name: string;
    title: string | null;
    description: string | null;
    suggestedHeading: Heading | null;
    suggestionSource: SuggestionSource | null;
    /** What a person chose or accepted from the suggestion; null until then */
    heading: Heading | null;
    state: "confirmed" | "notConfirmedYet";
    /** Names only: Orbit never sends people's emails */
    confirmedBy: string | null;
    movedBy: string | null;
    /** An App action's own choice over its heading's (Ask, Do, Ignore for Bricks); null follows the heading. Always null on a bot's own server. */
    setting: Setting | null;
    /** It pays or deletes for good: Tap or Never. An older Orbit says nothing. */
    tap?: boolean;
    /** The row Orbit files it under; null from an older Orbit */
    row?: Row | null;
    /** Voice may not run it Right away until its row, or itself, is chosen */
    notByVoice?: boolean;
    /** Not confirmed yet, and its owner confirms it by choosing Always */
    ownerConfirms?: boolean;
}

/**
 * What a server's rows are. `tools`: a bot's own server, each tool confirmed and moved by people. `appActions`: a ready-made
 * App's grant on a Brick, its rows are the App's actions as Universe sorted them: nothing to confirm, nothing to move, and each
 * may have its own choice.
 */
export type ServerKind = "tools" | "appActions";

export interface ServerTools {
    serverId: string;
    kind: ServerKind;
    state: ToolsState;
    /** Goes up with every change, so Confirm all only confirms the list the person saw */
    policyRevision: number;
    settings: Record<Heading, Setting>;
    /** What was chosen for the Pay or delete for good row; null or left out while nobody chose it */
    payDelete?: PayDelete | null;
    tools: ServerTool[];
    /** The server has more tools than Orbit keeps, so `tools` is only its first ones (Orbit #801) */
    truncated: boolean;
    /** How many tools the server has, when the bot server read them all; null when it only knew there were more */
    totalSeen: number | null;
}

export interface BotToolSettings {
    /** Asks before making more than this many things in one request; null is no limit */
    askBeforeMaking: number | null;
    askWhichWay: "rarely" | "beforeBiggerJobs" | "never";
    cardWaitMinutes: number;
    /** "Allow more of the same in this chat" ends after this long without the person's messages (Orbit #803) */
    allowMoreIdleMinutes: number;
    /** ...and after this long at most, even while they keep chatting */
    allowMoreMaxMinutes: number;
}

export const ASK_BEFORE_MAKING_CHOICES: ReadonlyArray<number | null> = [3, 5, 10, null];
export const ASK_WHICH_WAY_CHOICES: ReadonlyArray<BotToolSettings["askWhichWay"]> = [
    "rarely",
    "beforeBiggerJobs",
    "never",
];
export const CARD_WAIT_CHOICES: readonly number[] = [5, 10, 30];
export const ALLOW_MORE_IDLE_CHOICES: readonly number[] = [30, 60, 120];
export const ALLOW_MORE_MAX_CHOICES: readonly number[] = [240, 480, 1440];
export const DEFAULT_ALLOW_MORE_IDLE_MINUTES = 60;
export const DEFAULT_ALLOW_MORE_MAX_MINUTES = 480;

/** One remembered approval that is still alive: someone was allowed more of the same in a chat with this bot (Orbit #803, #805) */
export interface AllowedMore {
    id: string;
    /** Their name, or null when Orbit does not know them */
    name: string | null;
    isGuest: boolean;
    /** The tool's own title, else its name */
    tool: string;
    /** What stays as approved, in words ("WEB"): empty when nothing is worth saying */
    fixed: string;
}

/** The screens the Tools group opens in place of the bot page. A tool with no heading yet sits under "unsorted". */
export type ToolsScreen =
    | { kind: "server"; serverId: string }
    | { kind: "actions"; serverId: string; readOnly?: boolean; row?: Row }
    | { kind: "manage"; serverId: string }
    | { kind: "approvals" };

const DEFAULT_SETTINGS: Record<Heading, Setting> = {
    looksUp: "rightAway",
    makesNew: "rightAway",
    changesThings: "asksFirst",
    deletesOrSends: "asksFirst",
};

const obj = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const heading = (value: unknown): Heading | null =>
    typeof value === "string" && (HEADINGS as readonly string[]).includes(value) ? (value as Heading) : null;
const setting = (value: unknown, fallback: Setting): Setting =>
    typeof value === "string" && (SETTINGS as readonly string[]).includes(value) ? (value as Setting) : fallback;

function readTool(raw: unknown): ServerTool | undefined {
    const o = obj(raw);
    if (typeof o.id !== "string" || typeof o.name !== "string") return undefined;
    const source = str(o.suggestionSource);
    const suggested = heading(o.suggestedHeading);
    return {
        id: o.id,
        name: o.name,
        title: str(o.title),
        description: str(o.description),
        suggestedHeading: suggested,
        suggestionSource:
            suggested && (source === "server" || source === "description" || source === "builtIn") ? source : null,
        heading: heading(o.heading),
        state: o.state === "confirmed" ? "confirmed" : "notConfirmedYet",
        confirmedBy: str(obj(o.confirmedBy).name),
        movedBy: str(obj(o.movedBy).name),
        setting:
            typeof o.setting === "string" && (SETTINGS as readonly string[]).includes(o.setting)
                ? (o.setting as Setting)
                : null,
        tap: o.tap === true,
        row: typeof o.row === "string" && (ROWS as readonly string[]).includes(o.row) ? (o.row as Row) : null,
        notByVoice: o.notByVoice === true,
        ownerConfirms: o.ownerConfirms === true,
    };
}

/** Orbit's answer as the page uses it. Anything missing reads as nothing, never as a broken page. */
export function readServerTools(raw: unknown): ServerTools {
    const o = obj(raw);
    if (typeof o.serverId !== "string" || !Array.isArray(o.tools)) {
        throw new Error("Orbit answered with something the game does not understand");
    }
    const settings = obj(o.settings);
    const tools = o.tools.map(readTool).filter((tool): tool is ServerTool => tool !== undefined);
    return {
        serverId: o.serverId,
        // An older Orbit says nothing: a bot's own server, as before
        kind: o.kind === "appActions" ? "appActions" : "tools",
        state: o.state === "notCheckedYet" || o.state === "confirmed" ? o.state : "notConfirmedYet",
        policyRevision: typeof o.policyRevision === "number" ? o.policyRevision : 0,
        settings: {
            looksUp: setting(settings.looksUp, DEFAULT_SETTINGS.looksUp),
            makesNew: setting(settings.makesNew, DEFAULT_SETTINGS.makesNew),
            changesThings: setting(settings.changesThings, DEFAULT_SETTINGS.changesThings),
            deletesOrSends: setting(settings.deletesOrSends, DEFAULT_SETTINGS.deletesOrSends),
        },
        payDelete: o.payDelete === "asksFirst" || o.payDelete === "off" ? o.payDelete : null,
        tools,
        // An older Orbit sends neither field: the list reads as whole
        truncated: o.truncated === true,
        // A count that is not more than what is listed cannot be right, so it reads as not known
        totalSeen:
            o.truncated === true && Number.isInteger(o.totalSeen) && (o.totalSeen as number) > tools.length
                ? (o.totalSeen as number)
                : null,
    };
}

export function readBotToolSettings(raw: unknown): BotToolSettings {
    const o = obj(raw);
    const wait = typeof o.cardWaitMinutes === "number" ? o.cardWaitMinutes : 10;
    const way = ASK_WHICH_WAY_CHOICES.find((choice) => choice === o.askWhichWay) ?? "rarely";
    return {
        askBeforeMaking:
            o.askBeforeMaking === null ? null : typeof o.askBeforeMaking === "number" ? o.askBeforeMaking : 5,
        askWhichWay: way,
        cardWaitMinutes: wait,
        allowMoreIdleMinutes:
            typeof o.allowMoreIdleMinutes === "number" ? o.allowMoreIdleMinutes : DEFAULT_ALLOW_MORE_IDLE_MINUTES,
        allowMoreMaxMinutes:
            typeof o.allowMoreMaxMinutes === "number" ? o.allowMoreMaxMinutes : DEFAULT_ALLOW_MORE_MAX_MINUTES,
    };
}

/** What each remembered approval stays fixed on, in words: the values that are places or choices, never the text of anything */
function fixedWords(scope: unknown): string {
    const fixed = obj(obj(scope).fixed);
    const words = Object.values(fixed)
        .filter((value) => typeof value === "string" || typeof value === "number" || typeof value === "boolean")
        .map(String)
        .filter((word) => word.trim() !== "");
    const line = words.join(" · ");
    return line.length > 40 ? `${line.slice(0, 39)}…` : line;
}

/** Orbit's list of who is allowed more right now. A row that does not make sense is left out, never a broken page. */
export function readAllowedMore(raw: unknown): AllowedMore[] {
    const o = obj(raw);
    if (!Array.isArray(o.grants)) return [];
    const rows: AllowedMore[] = [];
    for (const item of o.grants) {
        const g = obj(item);
        if (typeof g.id !== "string" || typeof g.toolName !== "string") continue;
        const person = obj(g.person);
        rows.push({
            id: g.id,
            name: str(person.name)?.trim() || null,
            isGuest: person.isGuest === true,
            tool: str(g.toolTitle)?.trim() || g.toolName,
            fixed: fixedWords(g.scope),
        });
    }
    return rows;
}

/** Where a tool sits: what a person chose, or else what was suggested. Null when neither. */
export function headingOf(tool: ServerTool): Heading | null {
    return tool.heading ?? tool.suggestedHeading;
}

/** A tool's name as its own title gives it, else its name */
/**
 * An App with a key is used through Orbit and is not in the Brick's list of servers: its page still says its name, and can
 * disconnect it. It has no test to run.
 */
export function keyAppServer(botId: string, serverId: string, name: string): McpServer {
    return {
        id: serverId,
        botId,
        name,
        serverUrl: "",
        authType: "none",
        enabled: true,
        keyApp: true,
        createdAt: "",
        updatedAt: "",
    } as McpServer;
}

export function toolLabel(tool: ServerTool): string {
    return tool.title?.trim() || tool.name;
}

/** The row a tool shows under. One with no heading at all is under Send or post. */
export function rowOf(tool: ServerTool): Row {
    if (tool.row) return tool.row;
    const heading = headingOf(tool);
    return heading === null || heading === "deletesOrSends" ? "sendOrPost" : heading;
}

export function toolsInRow(tools: readonly ServerTool[], row: Row): ServerTool[] {
    return tools.filter((tool) => rowOf(tool) === row);
}

/** The stored heading a row's choice is saved under; Pay or delete for good has its own */
export function headingOfRow(row: Exclude<Row, "payOrDelete">): Heading {
    return row === "sendOrPost" ? "deletesOrSends" : row;
}

/**
 * What the Brick really does with a tool, as the page shows it: what the bot server goes by, never more than that. A list nobody
 * checked runs as it did (only paying and deleting ask); a tool nobody confirmed always asks.
 */
export function effectiveOf(tool: ServerTool, data: ServerTools): Setting {
    const held = data.settings[headingOf(tool) ?? "deletesOrSends"];
    if (tool.tap) return (tool.setting ?? held) === "off" ? "off" : "asksFirst";
    if (data.state === "notCheckedYet") return "rightAway";
    if (tool.state !== "confirmed") return held === "off" || tool.setting === "off" ? "off" : "asksFirst";
    return tool.setting ?? held;
}

/** The one choice every tool of a row goes by, "mixed" when they differ, null for a row with nothing in it */
export function rowChoice(data: ServerTools, row: Row): Setting | "mixed" | null {
    const values = new Set(toolsInRow(data.tools, row).map((tool) => effectiveOf(tool, data)));
    if (values.size === 0) return null;
    return values.size === 1 ? [...values][0] : "mixed";
}

/**
 * The choices a tool offers: paying and deleting are Tap or Never, and a tool nobody confirmed can't be Always (but for one its
 * owner confirms by choosing it)
 */
export function choicesFor(tools: readonly ServerTool[], data: ServerTools): readonly Setting[] {
    if (tools.some((tool) => tool.tap)) return ["asksFirst", "off"];
    const waits = (tool: ServerTool) => tool.state !== "confirmed" && !tool.ownerConfirms;
    if (data.state !== "notCheckedYet" && tools.some(waits)) return ["asksFirst", "off"];
    return APP_SETTINGS;
}

/** One action's choices: under a heading on Never, one nobody confirmed stays Never (its own choice can't open it) */
export function choicesForOne(tool: ServerTool, data: ServerTools): readonly Setting[] {
    const held = data.settings[headingOf(tool) ?? "deletesOrSends"];
    const shut = !tool.tap && data.state !== "notCheckedYet" && tool.state !== "confirmed" && !tool.ownerConfirms;
    return shut && held === "off" ? ["off"] : choicesFor([tool], data);
}

/**
 * The rows that run without asking once every waiting action of an App of the Brick itself is confirmed, as its choices stand.
 * Paying and deleting always ask.
 */
export function openRows(data: ServerTools): Array<Exclude<Row, "payOrDelete">> {
    return ROWS.filter((row): row is Exclude<Row, "payOrDelete"> => {
        if (row === "payOrDelete") return false;
        const inRow = toolsInRow(data.tools, row);
        return (
            inRow.length > 0 &&
            inRow.every((tool) => (tool.setting ?? data.settings[headingOf(tool) ?? "deletesOrSends"]) === "rightAway")
        );
    });
}

/** The first few tool names for the quiet line under a row, and how many more there are */
export function briefNames(tools: readonly ServerTool[], shown = 3): { names: string[]; more: number } {
    return { names: tools.slice(0, shown).map(toolLabel), more: Math.max(0, tools.length - shown) };
}

/** The tools a search finds, by what a tool is called or says it does */
export function searchTools(tools: readonly ServerTool[], query: string): ServerTool[] {
    const q = query.trim().toLocaleLowerCase();
    if (!q) return [];
    return tools.filter((tool) =>
        [tool.title ?? "", tool.name, tool.description ?? ""].some((text) => text.toLocaleLowerCase().includes(q))
    );
}
