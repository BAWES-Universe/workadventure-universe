import type { ArtifactPublished } from "./ArtifactApi";

/**
 * What the Publish screens say about an artifact (Publish round 2, Khalid 9 Dec 2026). Nothing in here reads a store or talks to a
 * server, so every rule can be unit tested.
 */

/** Where an artifact stands for the people who open it by its link. */
export type PublishState =
    /** Not shared by link ("Just you", or only for its chat): nothing to publish. */
    | { kind: "none" }
    /** An older page whose link shows every change right away ("Every change goes live"). */
    | { kind: "live" }
    /** Shared by link and nothing is published: the link opens for nobody yet (never published, or unpublished). */
    | { kind: "notPublished" }
    /** Published: what visitors see is `version`, and `changes` says the latest has changes that are not published. */
    | { kind: "published"; version: number; at: string; changes: boolean };

export function publishStateOf(input: {
    openScope: string | undefined;
    published: ArtifactPublished | null | undefined;
    followsLatest: boolean | undefined;
    /** The newest version number. */
    latest: number;
}): PublishState {
    const byLink = input.openScope === "link" || input.openScope === "public";
    if (!byLink) return { kind: "none" };
    // A published version that is gone is no longer there for visitors: the page has to be published again
    const published = input.published && input.published.available !== false ? input.published : undefined;
    if (published) {
        return {
            kind: "published",
            version: published.version,
            at: published.at,
            changes: published.version < input.latest,
        };
    }
    if (input.openScope === "link" && input.followsLatest === true) return { kind: "live" };
    return { kind: "notPublished" };
}

/** "9:12 AM" in English, "٩:١٢ صباحًا" in Arabic: always the 12-hour clock with AM or PM. */
export function clockLabel(date: Date, locale: string): string {
    const hours = date.getHours();
    const minutes = date.getMinutes();
    const twelve = hours % 12 === 0 ? 12 : hours % 12;
    const clock = `${twelve}:${String(minutes).padStart(2, "0")}`;
    if (locale.toLowerCase().startsWith("ar")) {
        const digits = "٠١٢٣٤٥٦٧٨٩";
        return `${clock.replace(/[0-9]/g, (digit) => digits[Number(digit)])} ${hours < 12 ? "صباحًا" : "مساءً"}`;
    }
    return `${clock} ${hours < 12 ? "AM" : "PM"}`;
}

/** The words a time is told in: what it says for today, for yesterday, and for a moment ago. */
export interface WhenWords {
    today: string;
    yesterday: string;
    justNow: string;
}

/** A moment ago counts as "just now": a publish or a restore the person is still looking at. */
const JUST_NOW_MS = 2 * 60 * 1000;

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/**
 * "just now", "today 9:12 AM", "yesterday 6:40 PM", or "Dec 5 9:12 AM", in the reader's own clock. Empty for a time that cannot be read.
 */
export function publishWhen(
    iso: string | undefined | null,
    locale: string,
    words: WhenWords,
    now: Date = new Date()
): string {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const ago = now.getTime() - date.getTime();
    if (ago >= -30_000 && ago < JUST_NOW_MS) return words.justNow;
    const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
    const clock = clockLabel(date, locale);
    if (days === 0) return `${words.today} ${clock}`;
    if (days === 1) return `${words.yesterday} ${clock}`;
    // The same digits as the clock beside it
    const day = date.toLocaleDateString(locale.toLowerCase().startsWith("ar") ? "ar-u-nu-arab" : "en-US", {
        month: "short",
        day: "numeric",
        ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
    });
    return `${day} ${clock}`;
}

/** One change since the last publish, as the Publish changes sheet lists it: what changed, and who asked for it. */
export interface ChangeRow {
    number: number;
    summary: string | null;
    askedByName: string | null;
}

/**
 * The changes made since the version that was published, oldest first (the order they happened in): every version after it.
 * Nothing is listed for a page nothing was published of.
 */
export function changesSince(
    versions: readonly ChangeRow[] | undefined,
    publishedVersion: number | undefined
): ChangeRow[] {
    if (!versions || publishedVersion === undefined) return [];
    return versions
        .filter((version) => version.number > publishedVersion)
        .sort((a, b) => a.number - b.number)
        .map(({ number, summary, askedByName }) => ({ number, summary, askedByName }));
}

/** What a row of Your artifacts says about who sees it, as a list of the parts of the line. */
export type PublishLineKind = "justYou" | "live" | "notPublished" | "published" | "publishedChanges";

export function publishLineOf(input: {
    openScope: string | undefined;
    published: ArtifactPublished | null | undefined;
    followsLatest: boolean | undefined;
    version: number;
}): PublishLineKind | undefined {
    if (input.openScope === "me") return "justYou";
    const state = publishStateOf({ ...input, latest: input.version });
    switch (state.kind) {
        case "live":
            return "live";
        case "notPublished":
            return "notPublished";
        case "published":
            return state.changes ? "publishedChanges" : "published";
        default:
            return undefined;
    }
}
