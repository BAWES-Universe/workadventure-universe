import { writable } from "svelte/store";
import { botApiService } from "../../../external-modules/bots/services/BotApiService";
import { loadMyApps } from "./AppsStore";
import { openKeyFormSheet } from "./KeyFormLink";

/**
 * The safe form for a key (Keys for Apps, game #2044). A Brick never takes a key in chat: it opens a link in its words,
 * `[Add your <service> key](#key-form=<id>)`, and this form is where the key is typed. The key goes to Orbit and nowhere else:
 * not into the chat, not into the Brick, not into memory, and it is never read back.
 */

export interface KeyTapCheck {
    method: string;
    url: string;
    keyIn: { in: "header" | "query"; name: string };
    /** Every header the request carries, as sent; the key's own line says how the key is written, never its value */
    headers: { name: string; value: string }[];
    body: string | null;
}

/** What the form shows, as Orbit reads it out for the person it was opened for. */
export interface KeyFormView {
    id: string;
    mode: "prefilled" | "custom";
    name: string;
    short: string;
    keyLabel: string;
    keyHint: string | null;
    /** Where the person finds the key; only ever shown as a link that opens in a new tab */
    helpUrl: string | null;
    host: string;
    hostReadable: string | null;
    source: string | null;
    differentSite: boolean;
    check: string | null;
    /**
     * A setup a Brick wrote with a check of its own: the exact request Orbit would send to prove the key, shown so the person can choose to send it. Sent
     * only when they tap "Check and save"; saving alone sends nothing. The key is never in it (it is said where the key goes).
     */
    tapCheck: KeyTapCheck | null;
    /** Set when pages of this person can take payments through the service: where buyers pay, and the answers that count as paid */
    payments: { checkoutHosts: string[]; paidWhen: string[]; testAndLive: boolean } | null;
    replacing: { keyLast4: string | null; mode: "test" | "live" | null } | null;
    triesLeft: number;
}

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

const textList = (value: unknown): string[] =>
    Array.isArray(value)
        ? value.filter((item): item is string => typeof item === "string" && item !== "").slice(0, 10)
        : [];

const MAX_SHOWN_HEADERS = 10;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/** The request a tap would send, or nothing unless every part of it is plain: a method, a secure address, and where the key goes. */
function tapCheckOf(value: unknown): KeyTapCheck | null {
    if (!isRecord(value) || !isRecord(value.keyIn)) return null;
    const method = text(value.method);
    const url = text(value.url);
    const where = value.keyIn.in === "header" || value.keyIn.in === "query" ? value.keyIn.in : null;
    const name = text(value.keyIn.name);
    if (!method || !/^[A-Z]{3,7}$/.test(method) || !url || !/^https:\/\/[^\s]+$/i.test(url) || !where || !name)
        return null;
    // Every header is shown or the request is not shown at all: one that was dropped, cut off or split by a line break would make "shown" differ from "sent"
    if (!Array.isArray(value.headers) || value.headers.length > MAX_SHOWN_HEADERS) return null;
    const headers: { name: string; value: string }[] = [];
    for (const header of value.headers) {
        const name = isRecord(header) ? text(header.name) : null;
        const content = isRecord(header) ? text(header.value) : null;
        if (!name || content === null || CONTROL_CHARACTERS.test(name) || CONTROL_CHARACTERS.test(content)) return null;
        headers.push({ name, value: content });
    }
    return { method, url, keyIn: { in: where, name }, headers, body: text(value.body) };
}

/** The request as the person reads it: the request line, then one line per header, exactly as they are sent. */
export function tapRequestText(tap: KeyTapCheck): string {
    return [`${tap.method} ${tap.url}`, ...tap.headers.map((header) => `${header.name}: ${header.value}`)].join("\n");
}

/** Cancel is not offered while a check is running: a request that was sent cannot be taken back. */
export const cancelBlocked = (busy: boolean, checkingNow: boolean): boolean => busy && checkingNow;

/**
 * Runs one at a time: a second call while one is running does nothing (it answers undefined). A flag the sheet shows (`busy`) is only updated after the
 * tap's own work, so two taps in the same moment would both pass it; this one is read and set in the same step.
 */
export function singleFlight<Args extends unknown[]>(
    run: (...args: Args) => Promise<void>
): (...args: Args) => Promise<void> {
    let running = false;
    return async (...args: Args) => {
        if (running) return;
        running = true;
        try {
            await run(...args);
        } finally {
            // eslint-disable-next-line require-atomic-updates -- only this function sets it, and a second call waits for it (the check above)
            running = false;
        }
    };
}

/** The request is shown only when it goes to the very host the sentence above it names, so the two can never say different things. */
function tapOnTheHost(tap: KeyTapCheck | null, host: string): KeyTapCheck | null {
    if (!tap) return null;
    try {
        const target = new URL(tap.url);
        return target.hostname.toLowerCase() === host.toLowerCase() || target.host.toLowerCase() === host.toLowerCase()
            ? tap
            : null;
    } catch {
        return null;
    }
}

/** The form out of Orbit's answer, or nothing when it is not one. A link to a help page must be a plain https address. */
export function parseKeyForm(value: unknown): KeyFormView | undefined {
    const form = isRecord(value) && isRecord(value.form) ? value.form : value;
    if (!isRecord(form)) return undefined;
    const id = text(form.id);
    const short = text(form.short);
    const host = text(form.host);
    if (!id || !short || !host) return undefined;
    const help = text(form.helpUrl);
    const replacing = isRecord(form.replacing) ? form.replacing : null;
    return {
        id,
        mode: form.mode === "custom" ? "custom" : "prefilled",
        name: text(form.name) ?? short,
        short,
        keyLabel: text(form.keyLabel) ?? `${short} key`,
        keyHint: text(form.keyHint),
        helpUrl: help && /^https:\/\/[^\s]+$/i.test(help) ? help : null,
        host,
        hostReadable: text(form.hostReadable),
        source: text(form.source),
        differentSite: form.differentSite === true,
        check: text(form.check),
        tapCheck: tapOnTheHost(tapCheckOf(form.tapCheck), host),
        payments:
            isRecord(form.payments) && textList(form.payments.checkoutHosts).length > 0
                ? {
                      checkoutHosts: textList(form.payments.checkoutHosts),
                      paidWhen: textList(form.payments.paidWhen),
                      testAndLive: form.payments.testAndLive === true,
                  }
                : null,
        replacing: replacing
            ? {
                  keyLast4: text(replacing.keyLast4),
                  mode: replacing.mode === "test" || replacing.mode === "live" ? replacing.mode : null,
              }
            : null,
        triesLeft: typeof form.triesLeft === "number" ? form.triesLeft : 0,
    };
}

/** What went wrong, in the words the sheet has for it. Never the key, never what the service said. */
export type KeyProblem = "rejected" | "invalid" | "unreachable" | "expired" | "used" | "tooMany" | "other";

export function keyProblemOf(error: unknown): KeyProblem {
    const code = (error as { code?: unknown } | null)?.code;
    switch (code) {
        case "rejected":
            return "rejected";
        case "invalid_key":
            return "invalid";
        case "unreachable":
            return "unreachable";
        case "expired":
        case "not_found":
            return "expired";
        case "used":
            return "used";
        case "too_many":
            return "tooMany";
        default:
            return "other";
    }
}

/** Whether Orbit asked to be sure: the key is a test key where a real one was, or the other way round. */
export function isModeChange(error: unknown): boolean {
    return (error as { code?: unknown } | null)?.code === "mode_change";
}

/** After a key is saved: the person's list of apps is read again so the new app (or the new key end) shows at once. */
export async function afterKeySaved(): Promise<void> {
    try {
        await loadMyApps(true);
    } catch (error) {
        console.warn("Could not read the apps again", error);
    }
    keySaves.update((count) => count + 1);
}

/** Counts the keys saved since the game opened: a page that shows a key's end and mode reads itself again when it changes. */
export const keySaves = writable(0);

/** Opens the form for replacing the key of an app of theirs. False when Orbit could not open it. */
export async function replaceKey(connectionId: string): Promise<boolean> {
    try {
        openKeyFormSheet(await botApiService.openKeyForm({ connectionId }));
        return true;
    } catch (error) {
        console.warn("Could not open the key form", error);
        return false;
    }
}
