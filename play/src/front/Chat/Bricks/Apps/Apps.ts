/**
 * Apps (game #2001): the apps a person connected, the ones they lent to a universe, and the ones that belong to a universe,
 * as Orbit sends them (`/api/me/apps`, `/api/me/universes`, `/api/me/team-apps`, `/api/bots/:id/apps/available`). Nothing in
 * here talks to a server or reads a store, so every rule can be unit tested. Orbit never sends how an app signs in, only
 * whether it still works.
 */

import { logoPath } from "./Directory";
import { parseGitHubWhere, type GitHubWhere } from "./GitHub";

/** The four things bots may use an app for, as Orbit names them for a lend. */
export const THINGS = ["lookUp", "make", "change", "deleteSend"] as const;
export type Thing = (typeof THINGS)[number];

export type Setting = "rightAway" | "asksFirst" | "off";

export interface AppBrick {
    botId: string;
    botName: string;
    serverId: string;
    enabled: boolean;
    settings: Record<Thing, Setting>;
}

/** One of the person's own apps, with the Bricks of theirs that use it. */
export interface MyApp {
    id: string;
    name: string;
    authType: string;
    /** "link" for an app the person pasted a link for ("Added by you") */
    source: string;
    connected: boolean;
    reconnectRequired: boolean;
    signInLostAt: string | null;
    connectedAt: string;
    /** Whether it can be lent to a universe: only an app added with a link and a key or nothing, never one signed in as the person */
    lendable: boolean;
    /** "direct" for an app with a key the person added on the safe form (game #2044); everything else signs in or is a link. */
    kind: "mcp" | "direct";
    /** For a key app: how the key ends, and whether it is a test key or a real one. Never more. */
    keyLast4: string | null;
    keyMode: "test" | "live" | null;
    bricks: AppBrick[];
    /** A super admin switched it off in Universe: its Bricks cannot use it for now. Absent until Orbit says. */
    switchedOff?: boolean;
    /** How many of the person's pages take payments through it now. Absent until Orbit says. */
    pages?: number;
    /** Orbit's picture path of its logo (see AppLogo), or null when the list has none. Absent from an older Orbit. */
    logo?: string | null;
}

export interface BrickChoice {
    id: string;
    name: string;
}

export interface LentBot {
    botId: string;
    botName: string;
    serverId: string;
    enabled: boolean;
    usesThisMonth: number;
}

/** Where one of the person's apps is lent, and what bots there may do with it. */
export interface Lend {
    universeId: string;
    universeName: string;
    /** Null when bots there may use it for all four things */
    things: Thing[] | null;
    /** Null for no limit */
    usesPerDay: number | null;
    usedToday: number;
    bots: LentBot[];
}

export interface UniverseChoice {
    id: string;
    name: string;
    /** "owner" owns the universe; "manage" has Manage bots there */
    access: "owner" | "manage";
}

export interface MyAppPage {
    app: MyApp;
    canLetUse: BrickChoice[];
    lentTo: Lend[];
    canLendTo: UniverseChoice[];
    /** The person's GitHub (game #2041): where it works, and where it waits for an owner's OK */
    github?: GitHubWhere;
}

export interface Person {
    id: string;
    name: string;
    /** They own the universe: shown as the owner, and never offered Remove. Absent until Orbit says. */
    owner?: boolean;
    /** It is the person looking at the page. Absent until Orbit says. */
    you?: boolean;
}

export interface TeamApp {
    id: string;
    name: string;
    universeId: string;
    universeName: string;
    authType: string;
    connected: boolean;
    reconnectRequired: boolean;
    signInLostAt: string | null;
    connectedAt: string;
    /** Who connected it, and whether they still manage it. Null when that person is gone. */
    connectedBy: (Person & { stillManages: boolean }) | null;
    managers: Person[];
    bots: { botId: string; botName: string; serverId: string; enabled: boolean }[];
    usesThisMonth: number;
    youManage: boolean;
}

export interface TeamAppPage {
    app: TeamApp;
    canAddAsManager: Person[];
    /** The bots in the universe that do not use it yet and that this person may let use it. Empty until Orbit says. */
    canLetUse: BrickChoice[];
}

/** A universe in "Your universes": the ones where the person manages bots, with how many apps belong to it. */
export interface MyUniverse {
    id: string;
    name: string;
    apps: number;
}

/** An app a bot could also use in its universe: lent there by the person asking, or one of the universe's own. */
export interface AvailableApp {
    connectionId: string;
    name: string;
    kind: "lent" | "team";
}

type Raw = Record<string, unknown>;

const isRaw = (value: unknown): value is Raw => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const count = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const when = (value: unknown): string | null =>
    typeof value === "string" && !Number.isNaN(new Date(value).getTime()) ? value : null;

function list<T>(value: unknown, one: (item: unknown) => T | undefined): T[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const out: T[] = [];
    for (const item of value) {
        const parsed = one(item);
        // One row that cannot be read makes the whole answer unreadable: a half list would hide an app that may be used
        if (parsed === undefined) return undefined;
        out.push(parsed);
    }
    return out;
}

const SETTINGS: Setting[] = ["rightAway", "asksFirst", "off"];

function settings(value: unknown): Record<Thing, Setting> {
    const raw = isRaw(value) ? value : {};
    const pick = (key: Thing): Setting => {
        const found = raw[key];
        return (SETTINGS as unknown[]).includes(found) ? (found as Setting) : "asksFirst";
    };
    return { lookUp: pick("lookUp"), make: pick("make"), change: pick("change"), deleteSend: pick("deleteSend") };
}

function things(value: unknown): Thing[] | null | undefined {
    if (value === null) return null;
    if (!Array.isArray(value)) return undefined;
    const kept = THINGS.filter((thing) => value.includes(thing));
    return kept.length === THINGS.length ? null : kept;
}

function brick(value: unknown): AppBrick | undefined {
    if (!isRaw(value)) return undefined;
    const botId = text(value.botId);
    const botName = text(value.botName);
    const serverId = text(value.serverId);
    if (!botId || !botName || !serverId) return undefined;
    return { botId, botName, serverId, enabled: value.enabled !== false, settings: settings(value.headings) };
}

export function parseMyApp(value: unknown): MyApp | undefined {
    if (!isRaw(value)) return undefined;
    const id = text(value.id);
    const name = text(value.name);
    const bricks = list(value.bricks, brick);
    if (!id || !name || !bricks) return undefined;
    return {
        id,
        name,
        authType: text(value.authType) ?? "none",
        source: text(value.source) ?? "link",
        connected: value.connected !== false,
        reconnectRequired: value.reconnectRequired === true,
        signInLostAt: when(value.signInLostAt),
        connectedAt: when(value.connectedAt) ?? "",
        lendable: value.lendable === true,
        kind: value.kind === "direct" ? "direct" : "mcp",
        keyLast4: text(value.keyLast4) ?? null,
        keyMode: value.keyMode === "test" || value.keyMode === "live" ? value.keyMode : null,
        bricks,
        switchedOff: value.switchedOff === true,
        pages: count(value.pages) ?? 0,
        logo: logoPath(value.logo),
    };
}

/** One page of the person's that takes payments through an app of theirs (game #2330). Never its key. */
export interface PageUse {
    id: string;
    title: string;
    /** "4.500", with the currency's own decimals */
    amount: string;
    currency: string;
    active: boolean;
    /** False when whoever tried to pay now would be refused, though the page was not stopped */
    takesPayments: boolean;
    /** Visitors by its link can pay only after the person publishes the page again */
    waitsForPublish: boolean;
    /** Paid since the start of the person's day: real payments, and test ones apart */
    paidToday: number;
    testPaidToday: number;
    /** How many items a page with items sells; absent for a page with one price */
    items?: number;
}

/** `/api/me/apps/pages`. Undefined when it is not that. */
export function parsePageUses(value: unknown, appId?: string): PageUse[] | undefined {
    if (!isRaw(value)) return undefined;
    const ids = new Set<string>();
    return list(value.pages, (item) => {
        if (!isRaw(item)) return undefined;
        const id = text(item.id);
        const amount = text(item.amount);
        const currency = text(item.currency);
        const status = text(item.status);
        if (!id || ids.has(id) || !amount || !currency || (status !== "active" && status !== "stopped")) return undefined;
        if (appId && item.connectionId !== undefined && item.connectionId !== appId) return undefined;
        ids.add(id);
        return {
            id,
            title: text(item.title) ?? "",
            amount,
            currency,
            active: status === "active",
            // An Orbit from before these says nothing about either
            takesPayments: item.takesPayments !== false,
            waitsForPublish: item.waitsForPublish === true,
            paidToday: count(item.paidSince) ?? 0,
            testPaidToday: count(item.testPaidSince) ?? 0,
            ...(Array.isArray(item.items) && item.items.length > 0 ? { items: item.items.length } : {}),
        };
    });
}

export type SaleState = "paid" | "sent" | "partly_refunded" | "refunded" | "checking" | "cant_confirm";
const SALE_STATES: readonly string[] = ["paid", "sent", "partly_refunded", "refunded", "checking", "cant_confirm"];

export interface Sale {
    id: string;
    state: SaleState;
    /** Marked as sent by the seller: a partly refunded sale may still be to send */
    sent: boolean;
    /** The service shows money given back that could not be read as an amount */
    refundUnread?: boolean;
    amount: string;
    currency: string;
    at: string;
    /** What the buyer chose to tell the seller */
    note: string | null;
    contact: string | null;
    /** What was bought, from a page with items; `amount` is the line's total */
    lines?: { name: string; qty: number; amount: string }[];
    /** The sale's number for this seller */
    number: number | null;
    /** The payment service's id of the payment, to find it there */
    ref: string | null;
    /** The service the money went through; null when that app is no longer connected */
    app?: string | null;
    /** Only a buyer who was told that the seller sees their name */
    buyer: SaleBuyer | null;
    /** In the list of everything sold: the page it was sold from, and whether its service tells us about refunds */
    page?: string;
    reported?: boolean;
}

export interface SaleBuyer {
    name: string;
    /** To message them; null for a guest */
    chatId: string | null;
    /** Their avatar's pictures, bottom to top */
    woka: string[];
}

export interface SaleTotals {
    count: number;
    totals: { currency: string; amount: string }[];
}

export interface SalesStats {
    today: SaleTotals;
    week: SaleTotals;
    toSend: { count: number; oldest: string | null };
}

export interface SaleItem {
    id: string;
    name: string;
    amount: string;
    soldOut: boolean;
}

export interface SalesList {
    orders: Sale[];
    /** Ask for the ones before these with this; null when there are none */
    next: string | null;
}

export interface PageSales {
    title: string;
    active: boolean;
    takesPayments: boolean;
    live: SalesList;
    /** Payments made with a test key, always apart: no money moved */
    test: SalesList;
    refundsReported: boolean;
    currency: string;
    /** The app the page pays through, by name */
    app: string;
    stats: SalesStats | null;
    /** What the page sells, when it sells items */
    items: SaleItem[];
}

function parseSalesList(value: unknown): SalesList | undefined {
    if (!isRaw(value)) return undefined;
    const orders = list(value.orders, (item): Sale | undefined => {
        if (!isRaw(item)) return undefined;
        const id = text(item.id);
        const state = text(item.state);
        const amount = text(item.amount);
        const currency = text(item.currency);
        const at = text(item.at);
        if (!id || !state || !SALE_STATES.includes(state) || !amount || !currency || !at) return undefined;
        const lines = list(item.lines, (line) => {
            if (!isRaw(line)) return undefined;
            const name = text(line.name);
            const qty = count(line.qty);
            const total = text(line.amount);
            return name && qty && total ? { name, qty, amount: total } : undefined;
        });
        const buyer = isRaw(item.buyer) ? item.buyer : undefined;
        const buyerName = text(buyer?.name);
        return {
            id,
            state: state as SaleState,
            sent: item.sent === true || state === "sent",
            ...(item.refundUnread === true ? { refundUnread: true } : {}),
            amount,
            currency,
            at,
            note: text(item.note) ?? null,
            contact: text(item.contact) ?? null,
            ...(lines ? { lines } : {}),
            number: count(item.number) ?? null,
            ...(text(item.page) ? { page: text(item.page) } : {}),
            ...(typeof item.reported === "boolean" ? { reported: item.reported } : {}),
            ref: text(item.ref) ?? null,
            app: text(item.app) ?? null,
            buyer: buyerName
                ? {
                      name: buyerName,
                      chatId: text(buyer?.chatId) ?? null,
                      woka: list(buyer?.woka, (url) => text(url)) ?? [],
                  }
                : null,
        };
    });
    return orders ? { orders, next: text(value.next) ?? null } : undefined;
}

function parseTotals(value: unknown): SaleTotals | undefined {
    if (!isRaw(value)) return undefined;
    const sales = count(value.count);
    const totals = list(value.totals, (item) => {
        if (!isRaw(item)) return undefined;
        const currency = text(item.currency);
        const amount = text(item.amount);
        return currency && amount ? { currency, amount } : undefined;
    });
    return sales !== undefined && totals ? { count: sales, totals } : undefined;
}

function parseSalesStats(value: unknown): SalesStats | null {
    if (!isRaw(value) || !isRaw(value.toSend)) return null;
    const today = parseTotals(value.today);
    const week = parseTotals(value.week);
    const waiting = count(value.toSend.count);
    return today && week && waiting !== undefined
        ? { today, week, toSend: { count: waiting, oldest: when(value.toSend.oldest) } }
        : null;
}

/** `/api/me/apps/pages/:id/sales`. Undefined when it is not that. */
export function parsePageSales(value: unknown): PageSales | undefined {
    if (!isRaw(value) || !isRaw(value.page)) return undefined;
    const live = parseSalesList(value.live);
    const test = parseSalesList(value.test);
    if (!live || !test) return undefined;
    return {
        title: text(value.page.title) ?? "",
        active: value.page.status === "active",
        takesPayments: value.page.takesPayments !== false,
        live,
        test,
        refundsReported: value.refundsReported === true,
        currency: text(value.page.currency) ?? "",
        app: text(value.page.app) ?? "",
        stats: parseSalesStats(value.stats),
        items:
            list(value.page.items, (item): SaleItem | undefined => {
                if (!isRaw(item)) return undefined;
                const id = text(item.id);
                const name = text(item.name);
                const amount = text(item.amount);
                return id && name && amount ? { id, name, amount, soldOut: item.soldOut === true } : undefined;
            }) ?? [],
    };
}

/** `/api/me/apps/sales`: everything the person sold, which is no one page's. Undefined when it is not that. */
export function parseAllSales(value: unknown): PageSales | undefined {
    if (!isRaw(value)) return undefined;
    const live = parseSalesList(value.live);
    const test = parseSalesList(value.test);
    if (!live || !test) return undefined;
    return {
        title: "",
        active: false,
        takesPayments: false,
        live,
        test,
        refundsReported: value.refundsReported === true,
        currency: "",
        app: "",
        stats: parseSalesStats(value.stats),
        items: [],
    };
}

/** `/api/me/apps/sales?summary=1`: whether the person has the "Sales" row, and how many orders wait to be sent. */
export function parseSalesSummary(value: unknown): { sells: boolean; toSend: number } | undefined {
    if (!isRaw(value) || typeof value.sells !== "boolean") return undefined;
    return { sells: value.sells, toSend: count(value.toSend) ?? 0 };
}

/** `/api/me/apps`: the person's apps and the Bricks they have. Undefined when it is not that. */
export function parseMyApps(value: unknown): { apps: MyApp[]; bricks: BrickChoice[] } | undefined {
    if (!isRaw(value)) return undefined;
    const apps = list(value.apps, parseMyApp);
    const bricks = list(value.bricks, parseBrickChoice);
    return apps && bricks ? { apps, bricks } : undefined;
}

function parseBrickChoice(value: unknown): BrickChoice | undefined {
    if (!isRaw(value)) return undefined;
    const id = text(value.id);
    const name = text(value.name);
    return id && name ? { id, name } : undefined;
}

function lentBot(value: unknown): LentBot | undefined {
    if (!isRaw(value)) return undefined;
    const botId = text(value.botId);
    const botName = text(value.botName);
    const serverId = text(value.serverId);
    if (!botId || !botName || !serverId) return undefined;
    return {
        botId,
        botName,
        serverId,
        enabled: value.enabled !== false,
        usesThisMonth: count(value.usesThisMonth) ?? 0,
    };
}

function lend(value: unknown): Lend | undefined {
    if (!isRaw(value)) return undefined;
    const universeId = text(value.universeId);
    const universeName = text(value.universeName);
    const lentThings = things(value.things);
    const bots = list(value.bots, lentBot);
    if (!universeId || !universeName || lentThings === undefined || !bots) return undefined;
    const perDay = value.usesPerDay === null ? null : count(value.usesPerDay);
    if (perDay === undefined) return undefined;
    return {
        universeId,
        universeName,
        things: lentThings,
        usesPerDay: perDay,
        usedToday: count(value.usedToday) ?? 0,
        bots,
    };
}

function universeChoice(value: unknown): UniverseChoice | undefined {
    if (!isRaw(value)) return undefined;
    const id = text(value.id);
    const name = text(value.name);
    return id && name ? { id, name, access: value.access === "owner" ? "owner" : "manage" } : undefined;
}

/** `/api/me/apps/:id`: one of the person's apps, with where it is lent and where it could still be. */
export function parseMyAppPage(value: unknown): MyAppPage | undefined {
    if (!isRaw(value)) return undefined;
    const app = parseMyApp(value.app);
    const canLetUse = list(value.canLetUse, parseBrickChoice);
    const lentTo = list(value.lentTo, lend);
    const canLendTo = list(value.canLendTo, universeChoice);
    if (!app || !canLetUse || !lentTo || !canLendTo) return undefined;
    const github = app.source === "github" ? parseGitHubWhere(value.github) : undefined;
    return { app, canLetUse, lentTo, canLendTo, ...(github ? { github } : {}) };
}

function person(value: unknown): Person | undefined {
    if (!isRaw(value)) return undefined;
    const id = text(value.id);
    const name = text(value.name);
    if (!id || !name) return undefined;
    return {
        id,
        name,
        ...(typeof value.owner === "boolean" ? { owner: value.owner } : {}),
        ...(typeof value.you === "boolean" ? { you: value.you } : {}),
    };
}

function teamBot(value: unknown): TeamApp["bots"][number] | undefined {
    if (!isRaw(value)) return undefined;
    const botId = text(value.botId);
    const botName = text(value.botName);
    const serverId = text(value.serverId);
    return botId && botName && serverId ? { botId, botName, serverId, enabled: value.enabled !== false } : undefined;
}

export function parseTeamApp(value: unknown): TeamApp | undefined {
    if (!isRaw(value)) return undefined;
    const id = text(value.id);
    const name = text(value.name);
    const universeId = text(value.universeId);
    const managers = list(value.managers, person);
    const bots = list(value.bots, teamBot);
    if (!id || !name || !universeId || !managers || !bots) return undefined;
    const by = person(value.connectedBy);
    const connectedBy =
        by && isRaw(value.connectedBy) ? { ...by, stillManages: value.connectedBy.stillManages !== false } : null;
    return {
        id,
        name,
        universeId,
        universeName: text(value.universeName) ?? "",
        authType: text(value.authType) ?? "none",
        connected: value.connected !== false,
        reconnectRequired: value.reconnectRequired === true,
        signInLostAt: when(value.signInLostAt),
        connectedAt: when(value.connectedAt) ?? "",
        connectedBy,
        managers,
        bots,
        usesThisMonth: count(value.usesThisMonth) ?? 0,
        youManage: value.youManage !== false,
    };
}

/** `/api/me/universes/:id/apps`: the universe's own apps the person manages. */
export function parseTeamApps(value: unknown): TeamApp[] | undefined {
    return isRaw(value) ? list(value.apps, parseTeamApp) : undefined;
}

/** `/api/me/team-apps/:id`: one of the universe's own apps, and the people who could be added as managers. */
export function parseTeamAppPage(value: unknown): TeamAppPage | undefined {
    if (!isRaw(value)) return undefined;
    const app = parseTeamApp(value.app);
    const canAddAsManager = list(value.canAddAsManager, person);
    // Absent until Orbit sends it: the page then has nothing to offer, as before. One that cannot be read offers nothing.
    const canLetUse = list(value.canLetUse, parseBrickChoice) ?? [];
    return app && canAddAsManager ? { app, canAddAsManager, canLetUse } : undefined;
}

/** `/api/me/universes`: "Your universes". Empty for anyone who manages bots nowhere, so the section does not show. */
export function parseMyUniverses(value: unknown): MyUniverse[] | undefined {
    if (!isRaw(value)) return undefined;
    return list(value.universes, (item) => {
        if (!isRaw(item)) return undefined;
        const id = text(item.id);
        const name = text(item.name);
        return id && name ? { id, name, apps: count(item.apps) ?? 0 } : undefined;
    });
}

/** `/api/bots/:id/apps/available`: "More apps it can use here". */
export function parseAvailableApps(value: unknown): AvailableApp[] | undefined {
    if (!isRaw(value)) return undefined;
    return list(value.apps, (item) => {
        if (!isRaw(item)) return undefined;
        const connectionId = text(item.connectionId);
        const name = text(item.name);
        return connectionId && name ? { connectionId, name, kind: item.kind === "team" ? "team" : "lent" } : undefined;
    });
}

/**
 * Names in a row of words: "Brick", "Brick and Studio Brick", "Brick, Studio Brick and 2 more". Up to `show` names are
 * said; the rest are counted.
 */
export function namesLine(names: string[], and: string, more: (count: number) => string, show = 2): string {
    if (names.length <= show) {
        return names.length <= 1
            ? names.join("")
            : `${names.slice(0, -1).join(", ")} ${and} ${names[names.length - 1]}`;
    }
    return `${names.slice(0, show).join(", ")} ${and} ${more(names.length - show)}`;
}

/** A day like "12 Nov", the same short form the Bricks pages use. */
export function dayOf(at: string | null, locale: string | undefined): string {
    if (!at) return "";
    const date = new Date(at);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleDateString(locale?.toLowerCase().startsWith("en") ? "en-GB" : locale, {
        day: "numeric",
        month: "short",
    });
}

/**
 * The limits a person can pick for "Uses a day there": the starting values, plus the one a lend already has when it is
 * not among them, so Change never shows a choice that is not the real one. Null is "No limit".
 */
export function usesChoices(current: number | null | undefined): (number | null)[] {
    const choices: (number | null)[] = [50, 200, 500, null];
    if (typeof current === "number" && !choices.includes(current)) {
        choices.splice(choices.length - 1, 0, current);
        const numbers = choices.filter((choice): choice is number => choice !== null).sort((a, b) => a - b);
        return [...numbers, null];
    }
    return choices;
}

/** The words of the one-line summary of what a Brick may do with an app, from its four settings. */
export function settingsGroups(settingsOf: Record<Thing, Setting>): {
    rightAway: Thing[];
    asksFirst: Thing[];
    off: Thing[];
} {
    return {
        rightAway: THINGS.filter((thing) => settingsOf[thing] === "rightAway"),
        asksFirst: THINGS.filter((thing) => settingsOf[thing] === "asksFirst"),
        off: THINGS.filter((thing) => settingsOf[thing] === "off"),
    };
}

/** Someone's apps, as the Apps row of the Bricks page says it: "Gmail, Google Calendar, GitHub and 2 more". */
export function appsRowNames(apps: MyApp[], and: string, more: (count: number) => string): string {
    return namesLine(
        apps.map((app) => app.name),
        and,
        more,
        3
    );
}
