import type { Words } from "../../../i18n/dailyPublishing";
import type { CoWebsite } from "../../WebRtc/CoWebsite/CoWebsite";
import type { Day, Item, Personal } from "./api";

/** The day keys come from Orbit in the person's time zone. UTC here is just calendar arithmetic. */
export function monthGrid(key: string): string[] {
    const first = new Date(key.slice(0, 7) + "-01T00:00:00Z");
    const days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    return [
        ...Array<string>((first.getUTCDay() + 6) % 7).fill(""),
        ...Array.from({ length: days }, (_, i) => key.slice(0, 7) + "-" + String(i + 1).padStart(2, "0")),
    ];
}
export function moveMonth(key: string, delta: number): string {
    const first = new Date(key.slice(0, 7) + "-01T00:00:00Z");
    first.setUTCMonth(first.getUTCMonth() + delta);
    return first.toISOString().slice(0, 7);
}

export function label(key: string, locale: string, format: Intl.DateTimeFormatOptions): string {
    return new Date(key + "T00:00:00Z").toLocaleDateString(locale, { ...format, calendar: "gregory", timeZone: "UTC" });
}
export function weekFor(today: string): string[] {
    const date = new Date(today + "T00:00:00Z");
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    return Array.from({ length: 7 }, () => {
        const key = date.toISOString().slice(0, 10);
        date.setUTCDate(date.getUTCDate() + 1);
        return key;
    });
}
export function byDate(days: Day[]): Map<string, Day> {
    return new Map(days.map((day) => [day.date, day]));
}

export function dayDone(me: Personal): boolean {
    return me.doneToday && me.days.some((day) => day.date === me.today);
}

/** The producer passes the actual publish result, never an optimistic button click or a later listing check. */
export type ShareResult =
    | { destination: "team"; team: string; open: () => void }
    | { destination: "discover"; listed: boolean; open: () => void };
export function receipt(result: ShareResult, completedToday: boolean, words: Words) {
    const team = result.destination === "team";
    const line = team ? words.added.replace("{team}", () => result.team) : words.checking;
    const action = team ? (completedToday ? words.view : words.there) : result.listed ? words.listed : undefined;
    return { line: completedToday ? words.done : team || !result.listed ? line : "", action };
}

export function openProject(item: Item, opened?: (coWebsite: CoWebsite) => void): void {
    if (item.teamCopyId) return;
    void Promise.all([import("../openArtifact"), import("../artifactCard")]).then(
        ([{ openArtifactFromCard }, { artifactKindOf }]) => {
            const coWebsite = openArtifactFromCard(
                {
                    id: item.artifactId,
                    title: item.title,
                    version: item.version,
                    kind: artifactKindOf(item.kind),
                    maker: item.makerName,
                },
                undefined
            );
            opened?.(coWebsite);
        }
    );
}
