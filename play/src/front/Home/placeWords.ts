import type { TranslationFunctions } from "../../i18n/i18n-types";
import { formatRowTime } from "../Chat/Components/OneList/OneListOrder";
import type { LivePlace } from "./LivePlaces";

/** Who is in a place: their names, short enough to be read whole beside a green dot. */
export function whoIsIn(LL: TranslationFunctions, place: Pick<LivePlace, "people" | "count" | "you">): string {
    const names = place.people.map((person) => person.name);
    if (place.count === 0 && names.length === 0) return LL.home.place.quiet();
    if (names.length === 0) return LL.home.place.here(place.count);
    const others = Math.max(place.count - (place.you ? 1 : 0), names.length) - Math.min(names.length, 2);
    if (names.length === 1 && others === 0) return LL.home.place.personHere(names[0]);
    if (names.length === 1) return LL.home.place.here(place.count);
    if (others === 0) return LL.home.place.twoHere(names[0], names[1]);
    return LL.home.place.moreHere(names[0], names[1], others);
}

/** "Sara", "Sara and Dana", "Sara, Dana and 3 more". */
export function listNames(
    names: string[],
    locale: string,
    more: (count: number) => string,
    { most = 2, unnamed = 0 } = {}
): string {
    const all = unnamed === 0 && names.length <= most + 1;
    const said = all ? names : names.slice(0, most);
    const shown = all ? said : [...said, more(names.length - said.length + unnamed)];
    if (typeof Intl.ListFormat === "undefined") return shown.join(", ");
    return new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(shown);
}

/** The line under a live place's name: the universe it is part of, and its Bricks. Never how many are in it: its card says that. */
export function placeLine(LL: TranslationFunctions, place: LivePlace): string {
    return [place.universe?.name, place.bricks ? LL.home.place.brickCount(place.bricks) : undefined]
        .filter(Boolean)
        .join(" · ");
}

/** A UTC hour of the day, 0 to 23, on this person's own clock. Today's offset is used, so daylight saving is respected. */
export function sayHour(utcHour: number | null, locale: string, now = Date.now()): string {
    if (utcHour === null) return "–";
    const at = new Date(now);
    at.setUTCHours(utcHour, 0, 0, 0);
    return new Intl.DateTimeFormat(locale, { hour: "numeric" }).format(at);
}

/** How long ago, short: "20 min", "3 hr", "2 days". */
export function sayHowLong(LL: TranslationFunctions, since: string | null, locale: string, now = Date.now()): string {
    if (since === null) return "–";
    const minutes = Math.floor((now - Date.parse(since)) / 60_000);
    if (minutes < 1) return LL.home.space.justNow();
    const [count, unit] =
        minutes < 60
            ? [minutes, "minute"]
            : minutes < 60 * 24
            ? [Math.floor(minutes / 60), "hour"]
            : [Math.floor(minutes / (60 * 24)), "day"];
    return new Intl.NumberFormat(locale, { style: "unit", unit: String(unit), unitDisplay: "short" }).format(
        Number(count)
    );
}

/** The day this person was last there, or the time today. */
export function sayWhen(LL: TranslationFunctions, when: string, locale: string, now = Date.now()): string {
    return formatRowTime(Date.parse(when), now, locale, {
        justNow: LL.home.space.justNow(),
        minutes: String,
        yesterday: LL.home.space.yesterday(),
        clock: true,
    });
}
