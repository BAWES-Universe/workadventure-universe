import { ABSOLUTE_PUSHER_URL } from "../../Enum/ComputedConst";
import { localUserStore } from "../../Connection/LocalUserStore";

export interface Item {
    artifactId: string;
    version: number;
    title: string;
    kind: string;
    makerName: string;
    teamCopyId?: string;
    canPin?: boolean;
}
export interface Pin extends Item {
    why: string;
}
/** Writing on a day that is not saved yet. */
export interface Draft {
    note?: string;
    editing?: Item;
    explanation?: string;
}
export interface Day {
    date: string;
    note?: string;
    items: Item[];
}
export interface Progress {
    days: Day[];
    streak: number;
    points: number | null;
}
interface Named {
    id: string;
    name: string;
}
export interface Personal extends Progress {
    userId?: string;
    today: string;
    doneToday: boolean;
    week: string[];
    teams: Named[];
    pins: Pin[];
}
export interface Team {
    teamId: string;
    today: string;
    members: (Named & Progress)[];
}

async function ask<T>(path: string, input: object): Promise<T> {
    const token = localUserStore.getAuthToken();
    if (!token) throw new Error("Sign in required");
    const response = await fetch(ABSOLUTE_PUSHER_URL + "daily-publishing/" + path, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json", Authorization: token },
        body: JSON.stringify(
            path === "profile" ? input : { ...input, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
        ),
    });
    if (!response.ok) throw new Error("Daily publishing unavailable");
    const result = (await response.json()) as T;
    if (token !== localUserStore.getAuthToken()) throw new Error("Session changed");
    return result;
}

export const loadPersonal = () => ask<Personal>("me", {});
export const loadTeam = (teamId: string) => ask<Team>("team", { teamId });
export const loadProfile = (userId: string) => ask<{ pins: Pin[] }>("profile", { userId });
export const saveNote = (date: string, note: string) => ask<{ date: string; note: string }>("note", { date, note });
export const savePin = ({ artifactId, version }: Item, why: string | null) =>
    ask<{ pins: Pin[] }>("pin", { artifactId, version, why });
