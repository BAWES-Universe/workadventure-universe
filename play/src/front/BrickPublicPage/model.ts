/** A server projection for one viewer. In particular no draft, chat, private skill text or full Bot record. */
export const choices = ["visible", "friends", "onlyMe"] as const;
export type Visibility = (typeof choices)[number];
export type Change = { visibility: Visibility } | { lineId: string; hidden: boolean };
export const topics = ["price-menu", "invoice-check", "shop-sign", "event-plan", "stock-check", "custom"] as const;
export type Topic = (typeof topics)[number];

export interface Skill {
    id: string;
    topic: Topic;
    /** The short name of a skill outside the five. Without one it reads as "a new skill". */
    title?: string;
    taught?: number;
    from?: string;
    hidden?: boolean;
}

export interface Help {
    id: string;
    kind: "skill" | "app" | "page" | "markdown" | "svg";
    topic?: Topic;
    title?: string;
    learner?: string;
    person: string;
    when: string;
    hidden?: boolean;
}

export interface Work {
    id: string;
    version: number;
    kind: string;
    title: string;
    picture?: string;
    teamId?: string;
}

export interface Page {
    id: string;
    name: string;
    description: string | null;
    ownerName: string;
    since: string;
    look?: string;
    own: boolean;
    visibility?: Visibility;
    madeBy?: string;
    madeCount: number;
    visit?: { url: string; picture?: string };
    thanks: number;
    people: number;
    skills: Skill[];
    helped: Help[];
    work: Work[];
}

const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const label = (s: unknown): s is string => typeof s === "string" && !!s.trim();
const date = (s: unknown) => label(s) && Number.isFinite(Date.parse(s));

/** Unknown/old responses cannot install a menu action. A null page is Orbit's single unavailable state. */
export function parsePage(answer: unknown, wanted: string): Page | null {
    if (!answer || typeof answer !== "object" || !("page" in answer)) throw new Error("No page response");
    if (answer.page === null) return null;
    const page = answer.page as Page;
    if (
        !page ||
        page.id !== wanted ||
        !label(page.name) ||
        typeof page.ownerName !== "string" ||
        !date(page.since) ||
        typeof page.own !== "boolean" ||
        (page.own && (!page.visibility || !choices.includes(page.visibility))) ||
        ![page.thanks, page.people, page.madeCount].every(count) ||
        !Array.isArray(page.skills) ||
        !Array.isArray(page.helped) ||
        !Array.isArray(page.work)
    )
        throw new Error("Unexpected page response");

    const allowed = (line: Skill | Help) =>
        label(line.id) && (page.own || !line.hidden) && (line.title === undefined || label(line.title));
    const skills = page.skills.filter(
        (s) => allowed(s) && topics.includes(s.topic) && ((count(s.taught) && s.taught > 0) || label(s.from))
    );
    const helped = page.helped.filter(
        (h) =>
            allowed(h) &&
            label(h.person) &&
            date(h.when) &&
            (h.kind === "skill"
                ? h.topic && topics.includes(h.topic) && label(h.learner)
                : ["app", "page", "markdown", "svg"].includes(h.kind))
    );
    const work = page.work.filter(
        (w) =>
            label(w.id) &&
            label(w.title) &&
            count(w.version) &&
            w.version > 0 &&
            label(w.kind) &&
            (w.teamId === undefined || label(w.teamId))
    );
    if (!page.own && !skills.length && !helped.length && !work.length && !page.thanks) return null;
    return { ...page, skills, helped, work };
}

/** Never include the sharer's current room, invitation, query string, or spawn point. */
export function gameLink(origin: string, id: string): string {
    const link = new URL("/", origin);
    link.searchParams.set("brickPage", id);
    return link.href;
}

export function roomPath(raw: string | undefined, origin: string): string | undefined {
    if (!raw) return;
    try {
        const url = new URL(raw, origin);
        if (url.origin === origin && url.pathname.startsWith("/@/")) return url.pathname;
    } catch {
        return;
    }
    return;
}

/** A newer read, sign-out, closing, or switching pages retires all previous answers, including failures. */
export function latestPage() {
    let revision = 0;
    return {
        stop() {
            revision++;
        },
        async read(request: () => Promise<Page | null>, accept: (page: Page | null) => void, fail: () => void) {
            const mine = ++revision;
            try {
                const page = await request();
                if (mine === revision) accept(page);
            } catch {
                if (mine === revision) fail();
            }
        },
    };
}
