import { botApiService } from "../../external-modules/bots/services/BotApiService";

/**
 * "Wake <Brick> when something arrives" (approved item 44): the Brick's Apps as Orbit reports what each can honestly do,
 * and what is sent to keep watch. Orbit decides; this reads the answer and keeps the form's rules in one place.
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
        return [{ serverId, name, delivery, event: line(app.event), eventName: line(app.eventName), may }];
    });
    const shortest = answer.shortestRepeat;
    return { apps, shortestRepeat: typeof shortest === "number" && shortest > 0 ? shortest : 1 };
}

/** One pickable row is an App and, for one that tells at once, one thing it reports. */
export const wakeKey = (app: WakeApp): string => `${app.serverId}:${app.event ?? ""}`;

export interface WakeForm {
    words: string;
    /** As typed; an App that tells at once needs it. */
    maxPerDay: string;
    often: "daily" | "every";
    /** "HH:MM" */
    time: string;
    /** As typed. */
    hours: string;
}

export const emptyWakeForm = (): WakeForm => ({ words: "", maxPerDay: "", often: "daily", time: "", hours: "" });

/** A whole number of one or more, or null. */
export const wholeNumber = (typed: string): number | null => {
    const value = Number(typed.trim());
    return typed.trim() !== "" && Number.isInteger(value) && value >= 1 ? value : null;
};

/** What "Keep watch" sends, or null while something it needs is missing. Nothing is filled in for the person. */
export function wakeRequest(
    app: WakeApp,
    form: WakeForm,
    timeZone: string = Intl.DateTimeFormat().resolvedOptions().timeZone
): Record<string, unknown> | null {
    const words = form.words.trim();
    if (words === "" || app.delivery === "unavailable") return null;
    const base = { serverId: app.serverId, event: app.event, words, timeZone };
    if (app.delivery === "direct") {
        const maxPerDay = wholeNumber(form.maxPerDay);
        return maxPerDay === null ? null : { ...base, maxPerDay };
    }
    if (form.often === "daily") {
        return /^\d{2}:\d{2}$/.test(form.time)
            ? { ...base, cadence: { type: "daily", time: form.time, days: [0, 1, 2, 3, 4, 5, 6] } }
            : null;
    }
    const hours = wholeNumber(form.hours);
    return hours === null ? null : { ...base, cadence: { type: "every", minutes: hours * 60 } };
}

export async function readWakeChoices(brickId: string): Promise<WakeChoices> {
    return parseWakeChoices(await botApiService.getBrickWake(brickId));
}

export type WakeKept = "kept" | "off" | "too_many" | "too_often" | "unavailable" | "no_room" | "failed";

/** "Keep watch": how it ended, in the words the sheet can say. */
export async function keepWatch(brickId: string, request: Record<string, unknown>): Promise<WakeKept> {
    try {
        await botApiService.makeBrickWake(brickId, request);
        return "kept";
    } catch (error) {
        console.warn("Could not keep watch", error);
        const code = (error as { code?: unknown } | null)?.code;
        if (code === "off" || code === "too_many" || code === "too_often" || code === "no_room") return code;
        return code === "unavailable" || code === "not_at_once" ? "unavailable" : "failed";
    }
}
