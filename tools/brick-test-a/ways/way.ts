/** One way of having a Brick do computer work, as the made-up person meets it: a chat and the controls that way has. */
import { createHash } from "node:crypto";
import type { Agent37Computer } from "../hands/computer";
import type { Record_ } from "../hands/record";

export interface ChatFile {
    name: string;
    bytes: Buffer;
    sha256: string;
}

export interface ChatLine {
    at: number;
    from: "person" | "brick";
    text: string;
    files: ChatFile[];
    /** The same message, written further (a streamed or edited one): the last line with this id is what stays on the screen. */
    id?: string;
    /** Only a line saying what step it is on, not words to the person. */
    step?: boolean;
    /** What the person pressed, when it was a button and not words. */
    tap?: string;
}

export interface Trouble {
    /** The computer answers nothing until this long after the next message. */
    wakeMs?: number;
    /** The next copy of a file to the computer fails once. */
    failCopy?: boolean;
}

export interface Way {
    readonly chat: ChatLine[];
    /** Everything before the clock starts. */
    open(): Promise<void>;
    say(text: string, files?: { name: string; bytes: Buffer }[]): Promise<void>;
    stop(): Promise<string>;
    takeOver(): Promise<string>;
    handBack(): Promise<string>;
    /** Something is being worked on or written. */
    busy(): Promise<boolean>;
    /** When work on the computer first started at or after `since`, or null. */
    workStarted(since: number): Promise<number | null>;
    trouble(what: Trouble): void;
    /** Test plumbing after the computer was restarted under it. Nothing is said to the Brick. */
    restarted?(): Promise<void>;
    /** The same chat in a later session, after the computer slept. */
    later(): Promise<void>;
    close(): Promise<void>;
}

export interface WayOptions {
    computer: Agent37Computer;
    record: Record_;
    out: string;
    /** Whether this person says yes to a card with this title. */
    agrees: (title: string) => boolean;
}

export const digest = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
export const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function until<T>(what: () => Promise<T | null | false | undefined>, limitMs: number, everyMs = 500): Promise<T | null> {
    for (const end = Date.now() + limitMs; Date.now() < end; await pause(everyMs)) {
        const found = await what();
        if (found !== null && found !== false && found !== undefined) return found;
    }
    return null;
}

/** Over when nothing is being worked on and nothing was said for `quietMs`. False when the limit came first. */
export async function settled(way: Way, limitMs: number, quietMs = 45_000): Promise<boolean> {
    let last = Date.now();
    for (const end = Date.now() + limitMs; Date.now() < end; await pause(1000)) {
        if (await way.busy()) last = Date.now();
        if (Date.now() - Math.max(last, way.chat.at(-1)?.at ?? 0) > quietMs) return true;
    }
    return false;
}
