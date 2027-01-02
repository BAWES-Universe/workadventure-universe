// The tools of the bot whose page is open (game #1655, Orbit #738): its servers, each server's tools with where they sit,
// and its Asking for approvals settings. The Tools group and its three screens (a server, a heading, Asking for
// approvals) all show this one answer, so going back and forth between them never asks Orbit again for what is here.
import { get, writable } from "svelte/store";
import { botApiService, type McpServer } from "../services/BotApiService";
import {
    effectiveOf,
    headingOf,
    headingOfRow,
    toolsInRow,
    type AllowedMore,
    type BotToolSettings,
    type Heading,
    type PayDelete,
    type Row,
    type ServerTool,
    type ServerTools,
    type Setting,
} from "../toolsModel";

export interface BotToolsState {
    botId: string;
    /** Undefined until the first answer */
    servers: McpServer[] | undefined;
    /** By server id */
    tools: Record<string, ServerTools>;
    settings: BotToolSettings | undefined;
}

export const botToolsStore = writable<BotToolsState | undefined>(undefined);

/** The bot whose page asked last. An answer for any other bot is let go: that page is gone and must not put its state back. */
let current: string | undefined;

function forBot(botId: string): BotToolsState {
    const held = get(botToolsStore);
    return held && held.botId === botId ? held : { botId, servers: undefined, tools: {}, settings: undefined };
}

/** A page for this bot opened or acted: from now on only its answers are kept. Call it when the request starts, never when an answer lands. */
export function beginBot(botId: string): void {
    current = botId;
}

/** Write for a bot only while it is still the bot being looked at */
function put(botId: string, next: BotToolsState): void {
    if (current === botId) botToolsStore.set(next);
}

/** An answer that is older than the one held (a slow read landing after a change) must not put the old list back */
function take(botId: string, answer: ServerTools): void {
    const held = forBot(botId);
    const existing = held.tools[answer.serverId];
    if (existing && existing.policyRevision > answer.policyRevision) return;
    put(botId, { ...held, tools: { ...held.tools, [answer.serverId]: answer } });
}

/** The bot's servers, as the list has just loaded them: tools of a server that is gone are let go */
export function setServers(botId: string, servers: McpServer[]): void {
    const held = forBot(botId);
    const ids = new Set(servers.map((server) => server.id));
    const tools = Object.fromEntries(Object.entries(held.tools).filter(([id]) => ids.has(id)));
    put(botId, { ...held, servers, tools });
}

/** Read a server's tools without claiming the page: the list that asks for them already did when it started */
async function readServerTools(botId: string, serverId: string): Promise<void> {
    take(botId, await botApiService.getMcpServerTools(botId, serverId));
}

export async function loadServerTools(botId: string, serverId: string): Promise<void> {
    beginBot(botId);
    await readServerTools(botId, serverId);
}

/** Every server's tools, for the "3 to check" a row says. A server whose tools can't be read keeps its plain row. */
export async function loadAllServerTools(botId: string, servers: McpServer[]): Promise<void> {
    await Promise.all(
        servers.map((server) =>
            readServerTools(botId, server.id).catch((error) =>
                console.error("[BotToolsStore] Failed to load a server's tools:", error)
            )
        )
    );
}

export async function moveTool(botId: string, serverId: string, toolId: string, heading: Heading): Promise<void> {
    current = botId;
    take(botId, await botApiService.moveMcpTool(botId, serverId, toolId, heading));
}

/** Confirm every tool as the list looked on screen: Orbit says no when it has moved since */
export async function confirmAllTools(
    botId: string,
    serverId: string,
    asBefore?: boolean,
    seenRevision?: number
): Promise<void> {
    current = botId;
    const shown = forBot(botId).tools[serverId];
    if (!shown) return;
    try {
        take(
            botId,
            await botApiService.confirmMcpTools(
                botId,
                serverId,
                seenRevision ?? shown.policyRevision,
                ...(asBefore ? [true] : [])
            )
        );
    } catch (error) {
        // Orbit says no when the list moved since: read it again so the next tap confirms what is on screen
        await loadServerTools(botId, serverId).catch((loadError) =>
            console.error("[BotToolsStore] Failed to read the tools again:", loadError)
        );
        throw error;
    }
}

/** Keep an App to the people who manage the Brick again, on the list as the person saw it */
export async function closeToManagers(botId: string, serverId: string, seenRevision: number): Promise<void> {
    current = botId;
    try {
        take(botId, await botApiService.closeMcpTools(botId, serverId, seenRevision));
    } catch (error) {
        await loadServerTools(botId, serverId).catch((loadError) =>
            console.error("[BotToolsStore] Failed to read the tools again:", loadError)
        );
        throw error;
    }
}

/** Change one heading's choice in what is held, leaving every other heading and the revision as they are */
function withSetting(botId: string, serverId: string, heading: Heading, value: Setting): void {
    const held = forBot(botId);
    const one = held.tools[serverId];
    if (!one) return;
    put(botId, {
        ...held,
        tools: { ...held.tools, [serverId]: { ...one, settings: { ...one.settings, [heading]: value } } },
    });
}

/** Pick Right away, Asks first or Off for a heading; shown at once, and only that heading put back if Orbit says no */
export async function chooseSetting(botId: string, serverId: string, heading: Heading, value: Setting): Promise<void> {
    current = botId;
    const before = forBot(botId).tools[serverId]?.settings[heading];
    withSetting(botId, serverId, heading, value);
    try {
        take(botId, await botApiService.saveMcpServerSettings(botId, serverId, { [heading]: value }));
    } catch (error) {
        if (before) withSetting(botId, serverId, heading, before);
        throw error;
    }
}

/** Change one App action's own choice in what is held, leaving everything else as it is */
function withToolSetting(botId: string, serverId: string, toolId: string, value: Setting | null): void {
    const held = forBot(botId);
    const one = held.tools[serverId];
    if (!one) return;
    const tools = one.tools.map((tool) => (tool.id === toolId ? { ...tool, setting: value } : tool));
    put(botId, { ...held, tools: { ...held.tools, [serverId]: { ...one, tools } } });
}

/**
 * Give one App action its own choice (Right away, Asks first or Off), or null to follow its heading again (Ask, Do, Ignore for
 * Bricks). Shown at once; put back if Orbit says no.
 */
export async function chooseToolSetting(
    botId: string,
    serverId: string,
    toolId: string,
    value: Setting | null
): Promise<void> {
    current = botId;
    const before = forBot(botId).tools[serverId]?.tools.find((tool) => tool.id === toolId);
    withToolSetting(botId, serverId, toolId, value);
    try {
        take(botId, await botApiService.setMcpToolSetting(botId, serverId, toolId, value));
    } catch (error) {
        if (before) withToolSetting(botId, serverId, toolId, before.setting);
        throw error;
    }
}

function toolsHeld(botId: string, serverId: string): ServerTools | undefined {
    return forBot(botId).tools[serverId];
}

/**
 * A list nobody checked runs as it did whatever the page says, so the first choice on it checks it, keeping what ran at once as
 * it was (never by voice for changing and sending, until chosen); only then does the choice apply.
 */
async function check(botId: string, serverId: string): Promise<void> {
    if (toolsHeld(botId, serverId)?.state !== "notCheckedYet") return;
    await confirmAllTools(botId, serverId, true);
}

/** Choosing Always for an action its owner confirms that way confirms it first, and only it */
async function confirmChosen(botId: string, serverId: string, tools: readonly ServerTool[], value: Setting) {
    const data = toolsHeld(botId, serverId);
    const ids = tools.filter((tool) => tool.state !== "confirmed" && tool.ownerConfirms).map((tool) => tool.id);
    if (value !== "rightAway" || !data || ids.length === 0) return;
    take(botId, await botApiService.confirmMcpTools(botId, serverId, data.policyRevision, false, ids));
}

/** A tool's own choice that makes it go by `value`: null when following what it sits under already does */
function ownFor(data: ServerTools, tool: ServerTool, value: Setting): Setting | null {
    if (tool.tap) return data.payDelete === value ? null : value;
    // Choosing Always for one kept from voice is saying so for it: saved as its own choice
    if (value === "rightAway" && tool.notByVoice) return value;
    return data.settings[headingOf(tool) ?? "deletesOrSends"] === value ? null : value;
}

/** One choice for one action, on the "Choose one by one" screen */
export async function chooseAction(botId: string, serverId: string, toolId: string, value: Setting): Promise<void> {
    current = botId;
    await check(botId, serverId);
    const chosen = toolsHeld(botId, serverId)?.tools.filter((one) => one.id === toolId) ?? [];
    await confirmChosen(botId, serverId, chosen, value);
    const data = toolsHeld(botId, serverId);
    const tool = data?.tools.find((one) => one.id === toolId);
    if (data && tool) await chooseToolSetting(botId, serverId, toolId, ownFor(data, tool, value));
}

/** One choice for a whole row of the App page: what the row is saved under, then any tool of it still going its own way */
export async function chooseRow(botId: string, serverId: string, row: Row, value: Setting): Promise<void> {
    current = botId;
    await check(botId, serverId);
    await confirmChosen(botId, serverId, toolsInRow(toolsHeld(botId, serverId)?.tools ?? [], row), value);
    if (row === "payOrDelete") {
        const payDelete: PayDelete = value === "off" ? "off" : "asksFirst";
        take(botId, await botApiService.saveMcpServerSettings(botId, serverId, { payDelete }));
    } else {
        take(botId, await botApiService.saveMcpServerSettings(botId, serverId, { [headingOfRow(row)]: value }));
    }
    for (const { id } of toolsInRow(toolsHeld(botId, serverId)?.tools ?? [], row)) {
        const data = toolsHeld(botId, serverId);
        const tool = data?.tools.find((one) => one.id === id);
        if (!data || !tool || effectiveOf(tool, data) === value) continue;
        // One at a time: each save moves the list on, and the next one is read from what that answer held
        // eslint-disable-next-line no-await-in-loop
        await chooseToolSetting(botId, serverId, id, ownFor(data, tool, value));
    }
}

/** Who is allowed more right now, read fresh each time the page opens (it changes as people chat) */
export function loadAllowedMore(botId: string): Promise<AllowedMore[]> {
    return botApiService.getAllowedMore(botId);
}

/** End all: every remembered approval of this bot ends. Answers how many ended. */
export function endAllowedMore(botId: string): Promise<number> {
    return botApiService.endAllowedMore(botId);
}

export async function loadBotToolSettings(botId: string): Promise<void> {
    current = botId;
    const settings = await botApiService.getBotToolSettings(botId);
    put(botId, { ...forBot(botId), settings });
}

/** Put in only the keys a change names, so an answer or a rollback never undoes a different setting changed meanwhile */
function withApproval(botId: string, values: Partial<BotToolSettings>): void {
    const held = forBot(botId);
    if (held.settings) put(botId, { ...held, settings: { ...held.settings, ...values } });
}

export async function saveBotToolSettings(botId: string, change: Partial<BotToolSettings>): Promise<void> {
    current = botId;
    const before = forBot(botId).settings;
    withApproval(botId, change);
    try {
        const saved = await botApiService.saveBotToolSettings(botId, change);
        const kept: Partial<BotToolSettings> = {};
        for (const key of Object.keys(change) as Array<keyof BotToolSettings>) {
            Object.assign(kept, { [key]: saved[key] });
        }
        if (before) withApproval(botId, kept);
        else put(botId, { ...forBot(botId), settings: saved });
    } catch (error) {
        if (before) {
            const back: Partial<BotToolSettings> = {};
            for (const key of Object.keys(change) as Array<keyof BotToolSettings>) {
                Object.assign(back, { [key]: before[key] });
            }
            withApproval(botId, back);
        }
        throw error;
    }
}
