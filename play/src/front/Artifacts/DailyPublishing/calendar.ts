import type { Words } from "../../../i18n/dailyPublishing";
import type { Day, Item } from "./api";

/** The day keys come from Orbit in the person's time zone. UTC here is just calendar arithmetic. */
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

/** The producer passes the actual publish result, never an optimistic button click or a later listing check. */
export type ShareResult =
    | { destination: "team"; team: string; open: () => void }
    | { destination: "discover"; listed: boolean; open: () => void };
export function receipt(result: ShareResult, words: Words) {
    const team = result.destination === "team";
    const line = team ? words.added.replace("{team}", () => result.team) : result.listed ? "" : words.checking;
    const action = team ? words.there : result.listed ? words.listed : undefined;
    return { line, action };
}

export function openProject(item: Item): void {
    if (item.teamCopyId) return;
    void Promise.all([import("../openArtifact"), import("../artifactCard")]).then(
        ([{ openArtifactFromCard }, { artifactKindOf }]) => {
            openArtifactFromCard(
                {
                    id: item.artifactId,
                    title: item.title,
                    version: item.version,
                    kind: artifactKindOf(item.kind),
                    maker: item.makerName,
                },
                undefined
            );
        }
    );
}
