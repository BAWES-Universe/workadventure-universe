import { writable } from "svelte/store";
import type { Readable } from "svelte/store";
import type { TranslationFunctions } from "../../../i18n/i18n-types";
import { botApiService } from "../../external-modules/bots/services/BotApiService";

/**
 * The website Brick (item 73), its owner's side in the game: where the bubble shows, what the Brick may use for visitors,
 * who pays and how much, and the visitors' chats. Orbit keeps all of it and decides everything (`/api/bricks/:id/website`);
 * the game only draws what Orbit answers and sends back what the owner changed.
 */

export interface WebsiteSite {
    site: string;
    host: string;
    check: { found: boolean; at: string } | null;
}

export type WebsitePayer = "universe-ai" | "own-key";
export type WebsiteProblem = "off" | "no-sites" | "no-payer" | "no-total" | "no-key";

export interface WebsiteView {
    brick: { id: string; name: string };
    saved: boolean;
    snippet: string | null;
    sites: WebsiteSite[];
    companyName: string;
    defaultCompanyName: string;
    hello: string;
    questions: string[];
    linkLabel: string;
    linkUrl: string;
    instructions: string;
    notes: string[];
    pages: { url: string; title: string; failed: boolean }[];
    privacyUrl: string;
    filesOn: boolean;
    /** Null until the owner picks: nothing is picked for them, and visitors are not answered before. */
    payer: WebsitePayer | null;
    keyId: string | null;
    keys: { id: string; name: string; model: string | null; down: boolean }[];
    perVisitorReplies: number | null;
    perVisitorSeconds: number | null;
    totalReplies: number | null;
    totalHours: number | null;
    /** The space visitors' files may take, in MB. Null until the owner says: no file is taken before. */
    fileMbPerVisitor: number | null;
    fileMbTotal: number | null;
    keepMonths: number;
    problem: WebsiteProblem | null;
    allowance: { out: boolean; resetsAt: string | null; asked: boolean };
    chats: { total: number; asking: number };
}

export type WebsiteChange = Partial<{
    sites: string[];
    companyName: string;
    hello: string;
    questions: string[];
    linkLabel: string;
    linkUrl: string;
    instructions: string;
    notes: string[];
    pages: string[];
    privacyUrl: string;
    filesOn: boolean;
    payer: WebsitePayer;
    keyId: string | null;
    perVisitorReplies: number;
    perVisitorSeconds: number;
    totalReplies: number | null;
    totalHours: number | null;
    fileMbPerVisitor: number | null;
    fileMbTotal: number | null;
    keepMonths: number;
}>;

export interface VisitorChatRow {
    id: string;
    label: string;
    preview: string;
    site: string;
    lastAt: string;
    asking: boolean;
    /** Whether the Brick answered anything in it: a question can be there with no answer (a limit, a failed call). */
    answered: boolean;
}

export interface VisitorChat {
    id: string;
    label: string;
    site: string;
    email: string | null;
    asking: boolean;
    sentAt: string | null;
    messages: { from: string; text: string; files: string[]; at: string }[];
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export function isWebsiteView(value: unknown): value is WebsiteView {
    if (!record(value)) return false;
    return (
        Array.isArray(value.sites) &&
        Array.isArray(value.keys) &&
        Array.isArray(value.questions) &&
        Array.isArray(value.notes) &&
        Array.isArray(value.pages) &&
        record(value.allowance) &&
        record(value.chats) &&
        (value.perVisitorReplies === null || typeof value.perVisitorReplies === "number") &&
        (value.perVisitorSeconds === null || typeof value.perVisitorSeconds === "number")
    );
}

export function chatRows(value: unknown): { chats: VisitorChatRow[]; next: string | null } {
    if (!record(value) || !Array.isArray(value.chats)) throw new Error("Orbit answered with no list of chats");
    return { chats: value.chats as VisitorChatRow[], next: typeof value.next === "string" ? value.next : null };
}

export function visitorChat(value: unknown): VisitorChat {
    if (!record(value) || typeof value.id !== "string" || !Array.isArray(value.messages))
        throw new Error("Orbit answered with no chat");
    return value as unknown as VisitorChat;
}

/** What Orbit calls a refusal, when it named it. */
export const refusalCode = (error: unknown): string | undefined =>
    record(error) && typeof error.code === "string" ? error.code : undefined;

const refusalStatus = (error: unknown): number | undefined =>
    record(error) && typeof error.status === "number" ? error.status : undefined;

/** "loading" until the first answer; "hidden" for an Orbit that has no website Brick. */
export type WebsiteState = "loading" | "ready" | "failed" | "hidden";

export interface BrickWebsite {
    data: Readable<{ state: WebsiteState; view: WebsiteView | null }>;
    load: () => Promise<void>;
    /** Saves a change and shows Orbit's answer. Throws Orbit's refusal. */
    save: (change: WebsiteChange) => Promise<WebsiteView>;
    check: (site: string) => Promise<void>;
    askForMore: (lang: string) => Promise<void>;
}

const websites = new Map<string, BrickWebsite>();

/**
 * One Brick's website, the same for its two rows on the Brick page and for the screens they open, so a change on a screen
 * is on the rows when the person goes back.
 */
export function brickWebsite(brickId: string): BrickWebsite {
    const known = websites.get(brickId);
    if (known) return known;

    let current: { state: WebsiteState; view: WebsiteView | null } = { state: "loading", view: null };
    const store = writable(current);
    const put = (next: typeof current) => {
        current = next;
        store.set(next);
    };
    // Only the answer to the latest question is shown: a slow read never puts back what a later save changed. A read
    // never hides a save's answer either: one that crossed a save is asked again once the saving is done
    let asked = 0;
    let saved = 0;
    let saving = 0;
    let readAgain = false;
    // Two saves crossed: the earlier answer is not shown, so what Orbit holds is read once both are done
    let crossed = false;
    const checked = (answer: unknown): WebsiteView => {
        if (!isWebsiteView(answer)) throw new Error("Orbit answered with no website settings");
        return answer;
    };

    const load = async (): Promise<void> => {
        const mine = ++asked;
        const savedBefore = saved;
        let view: WebsiteView | null = null;
        let failure: unknown;
        try {
            view = checked(await botApiService.getBrickWebsite(brickId));
        } catch (error) {
            failure = error;
        }
        if (mine !== asked) return;
        if (saving > 0) {
            readAgain = true;
            return;
        }
        if (saved !== savedBefore) return load();
        if (view) put({ state: "ready", view });
        else if (refusalStatus(failure) === 404) put({ state: "hidden", view: null });
        else {
            console.warn("Could not read a Brick's website", failure);
            // What was read before stays on screen
            if (!current.view) put({ state: "failed", view: null });
        }
    };

    const website: BrickWebsite = {
        data: { subscribe: store.subscribe },
        load,
        save: async (change) => {
            const mine = ++saved;
            if (saving > 0) crossed = true;
            saving += 1;
            try {
                const view = checked(await botApiService.saveBrickWebsite(brickId, change));
                if (mine === saved) put({ state: "ready", view });
                return view;
            } finally {
                saving -= 1;
                if (saving === 0 && (readAgain || crossed)) {
                    readAgain = false;
                    crossed = false;
                    load().catch((error) => console.error(error));
                }
            }
        },
        check: async (site) => {
            await botApiService.checkBrickWebsiteSite(brickId, site);
            await load();
        },
        askForMore: async (lang) => {
            try {
                await botApiService.askBrickWebsiteReplies(brickId, lang);
            } catch (error) {
                // Not used up any more: the page reads how it stands now
                if (refusalCode(error) !== "not_used_up") throw error;
            }
            await load();
        },
    };
    websites.set(brickId, website);
    return website;
}

/** For tests: forgets every Brick's website. */
export function forgetBrickWebsites(): void {
    websites.clear();
}

/**
 * What still stops the bubble once the Brick is on. Orbit says "off" before anything else about a Brick that is off, so a
 * view read then can't say what else is missing. Kept in step with Orbit's `websiteProblem`.
 */
export function problemWhenOn(view: WebsiteView): WebsiteProblem | null {
    if (view.problem !== "off") return view.problem;
    if (view.sites.length === 0) return "no-sites";
    if (!view.payer) return "no-payer";
    if (!view.perVisitorReplies || !view.perVisitorSeconds || !view.totalReplies || !view.totalHours) return "no-total";
    if (view.payer === "own-key" && !view.keys.some((key) => key.id === view.keyId)) return "no-key";
    return null;
}

/** The line under "Website" on the Brick page. */
export function websiteBrief(
    state: WebsiteState,
    view: WebsiteView | null,
    name: string,
    words: TranslationFunctions
): string {
    const text = words.chat.brick.website;
    if (!view) return state === "failed" ? text.rowFailed() : words.chat.brick.loading();
    if (view.sites.length === 0) return text.rowNone();
    if (view.problem === "off") return text.rowOff({ name });
    if (view.problem === "no-payer") return text.rowNoPayer();
    if (view.problem === "no-total") return text.rowNoTotal();
    if (view.problem === "no-key") return text.rowNoKey();
    if (view.allowance.out && view.payer === "universe-ai") return text.rowUsedUp();
    return text.rowOn({ found: view.sites.filter((site) => site.check?.found).length, total: view.sites.length });
}

/** The line under "Visitors' chats" on the Brick page. */
export function chatsBrief(state: WebsiteState, view: WebsiteView | null, words: TranslationFunctions): string {
    const text = words.chat.brick.website;
    if (!view) return state === "failed" ? text.rowFailed() : words.chat.brick.loading();
    if (view.chats.asking > 0) return text.chatsAsking({ count: view.chats.asking });
    if (view.chats.total > 0) return text.chatsCount({ count: view.chats.total });
    return text.chatsNone();
}

/** "2 min ago", "1 hr ago", "yesterday": how long ago something was, in the person's language. */
export function ago(at: string, now: number, lang: string): string {
    const then = Date.parse(at);
    if (Number.isNaN(then)) return "";
    const seconds = Math.max(0, Math.round((now - then) / 1000));
    const format = new Intl.RelativeTimeFormat(lang, { numeric: "auto", style: "short" });
    if (seconds < 60) return format.format(0, "second");
    if (seconds < 3600) return format.format(-Math.floor(seconds / 60), "minute");
    if (seconds < 86_400) return format.format(-Math.floor(seconds / 3600), "hour");
    return format.format(-Math.floor(seconds / 86_400), "day");
}

/** The words for a change Orbit refused: its own reason where the game knows it. */
export function saveProblem(error: unknown, words: TranslationFunctions): string {
    const text = words.chat.brick.website;
    switch (refusalCode(error)) {
        case "bad_site":
            return text.badSite();
        case "bad_page":
            return text.badPage();
        case "page_not_yours":
            return text.pageNotYours();
        case "bad_key":
            return text.badKey();
        case "total_needed":
            return text.totalNeeded();
        case "file_space_needed":
            return text.fileSpaceNeeded();
        case "too_many_sites":
            return text.tooManySites();
        default:
            return text.saveFailed();
    }
}

/** A link a visitor may be given: empty (none), or an https address. */
export const isLink = (value: string): boolean => value.trim() === "" || /^https:\/\/\S+$/i.test(value.trim());

/** A field of several things, one per line, with the empty lines left out. */
export const lines = (value: string): string[] =>
    value
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);

/** The whole number typed in a field, within what Orbit takes; null for anything else. */
export function wholeNumber(value: string | number, max: number): number | null {
    const number = Number(value);
    return String(value).trim() !== "" && Number.isInteger(number) && number >= 1 && number <= max ? number : null;
}
