/**
 * The note that tells a person an App they asked for is ready (Apps for the full list). Pure: it builds the words, reads Orbit's
 * answer, and remembers when a person's asks were last looked up so Orbit is not asked on every reply.
 *
 * Orbit decides what is due: a claim marks each ready ask as told in the same step (so two Bricks answering at once do not both
 * say it), and a note that did not get out is released, so the next reply says it. The game follows the link in the words: it
 * opens the page that connects that App, by its key.
 */

/** An App the person asked for that is ready and not yet told. */
export interface ReadyApp {
    key: string;
    name: string;
}

const KEY = /^[\w.-]{1,80}$/;
const MAX_APPS = 5;

/** The apps in Orbit's answer to a claim; a row that is not whole is left out. */
export function readyAppsOf(value: unknown): ReadyApp[] {
    const apps = (value as { apps?: unknown } | null | undefined)?.apps;
    if (!Array.isArray(apps)) return [];
    const out: ReadyApp[] = [];
    for (const one of apps) {
        const { key, name } = (one ?? {}) as Record<string, unknown>;
        if (typeof key !== 'string' || !KEY.test(key) || typeof name !== 'string') continue;
        const clean = name.replace(/[\[\]()\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
        if (clean && !out.some((seen) => seen.key === key)) out.push({ key, name: clean });
        if (out.length >= MAX_APPS) break;
    }
    return out;
}

/** The words of the note for one App; the link opens that App's page in the game. */
export function appReadyLine(app: ReadyApp): string {
    return `${app.name} is ready. You asked for it. Connect it now and choose which Bricks can use it. [Connect ${app.name}](#app-new=${app.key})`;
}

/** How long a person's asks are left alone after they were looked up (a ready App waits at most this long for the next reply). */
export const READY_CHECK_EVERY_MS = 60_000;
const MAX_REMEMBERED = 5000;

export class ReadyAppChecks {
    private readonly last = new Map<string, number>();

    constructor(private readonly now: () => number = Date.now) {}

    /** Whether this person's asks should be looked up now; true counts as a lookup. */
    due(botId: string, userUuid: string): boolean {
        const key = `${botId}:${userUuid}`;
        const at = this.last.get(key);
        const now = this.now();
        if (at !== undefined && now - at < READY_CHECK_EVERY_MS) return false;
        this.last.delete(key);
        this.last.set(key, now);
        while (this.last.size > MAX_REMEMBERED) this.last.delete(this.last.keys().next().value!);
        return true;
    }
}
