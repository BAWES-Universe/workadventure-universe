import { writable } from "svelte/store";
import { botApiService } from "../../external-modules/bots/services/BotApiService";

/**
 * What wakes a Brick (approved item 44): its Apps as Orbit reports what each can honestly do. Watching is asked for in
 * chat and Orbit decides; this reads the answer for the "What wakes <Brick>" page.
 */

export type WakeDelivery = "direct" | "scheduled" | "unavailable";
export type WakeHeading = "lookUp" | "make" | "change" | "deleteSend";
export type WakeSetting = "rightAway" | "asksFirst" | "off";

export interface WakeApp {
    serverId: string;
    name: string;
    delivery: WakeDelivery;
    event: string | null;
    eventName: string | null;
    /** The path Orbit serves the App's picture at, or null */
    logo: string | null;
    may: { heading: WakeHeading; setting: WakeSetting; stricter: boolean }[];
}

export interface WakeChoices {
    apps: WakeApp[];
    /** The shortest wait between two looks, in minutes. */
    shortestRepeat: number;
}

const HEADINGS: readonly string[] = ["lookUp", "make", "change", "deleteSend"];
const SETTINGS: readonly string[] = ["rightAway", "asksFirst", "off"];
const line = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

export function parseWakeChoices(value: unknown): WakeChoices {
    const answer = (value ?? {}) as { apps?: unknown; shortestRepeat?: unknown };
    if (!Array.isArray(answer.apps)) throw new Error("No list of Apps");
    const apps = answer.apps.flatMap((one: unknown): WakeApp[] => {
        const app = (one ?? {}) as Record<string, unknown>;
        const serverId = line(app.serverId);
        const name = line(app.name);
        const delivery = app.delivery;
        if (serverId === null || name === null) return [];
        if (delivery !== "direct" && delivery !== "scheduled" && delivery !== "unavailable") return [];
        const may = Array.isArray(app.may)
            ? app.may.flatMap((row: unknown) => {
                  const { heading, setting, stricter } = (row ?? {}) as Record<string, unknown>;
                  return HEADINGS.includes(heading as string) && SETTINGS.includes(setting as string)
                      ? [
                            {
                                heading: heading as WakeHeading,
                                setting: setting as WakeSetting,
                                stricter: stricter === true,
                            },
                        ]
                      : [];
              })
            : [];
        const logo = line(app.logo);
        return [
            {
                serverId,
                name,
                delivery,
                event: line(app.event),
                eventName: line(app.eventName),
                logo: logo?.startsWith("/api/me/apps/logo/") ? logo : null,
                may,
            },
        ];
    });
    const shortest = answer.shortestRepeat;
    return { apps, shortestRepeat: typeof shortest === "number" && shortest > 0 ? shortest : 1 };
}

/** One pickable row is an App and, for one that tells at once, one thing it reports. */
export const wakeKey = (app: WakeApp): string => `${app.serverId}:${app.event ?? ""}`;

/** A whole number of one or more, or null. */
export const wholeNumber = (typed: string): number | null => {
    const value = Number(typed.trim());
    return typed.trim() !== "" && Number.isInteger(value) && value >= 1 ? value : null;
};

export async function readWakeChoices(brickId: string): Promise<WakeChoices> {
    return parseWakeChoices(await botApiService.getBrickWake(brickId));
}

/** What an App says it can report, as words for a row; null for one that is only looked at from time to time. */
export const wakeWhat = (app: WakeApp): string | null =>
    app.eventName?.replace(/\s+(trigger|event)$/i, "").trim() || null;

/** "You could also ask for": one thing from each App nothing watches yet. Orbit sends the Apps that tell at once first. */
export function wakeSuggestions(apps: WakeApp[], watched: (string | undefined)[], most = 3): WakeApp[] {
    const taken = new Set(watched);
    return apps
        .filter((app) => {
            if (app.delivery === "unavailable" || taken.has(app.serverId)) return false;
            taken.add(app.serverId);
            return true;
        })
        .slice(0, most);
}

/** Counts the switches thrown on "What wakes <Brick>", so the goals on the page under it are read again. */
export const wakesChanged = writable(0);
