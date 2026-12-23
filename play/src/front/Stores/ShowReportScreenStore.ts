import { writable } from "svelte/store";

interface UserReport {
    userUuid: string;
    userName: string;
    /** What they wrote that it is about: it starts the report. */
    said?: string;
}

export const userReportEmpty: UserReport = {
    userUuid: "",
    userName: "Empty",
};

export const showReportScreenStore = writable<UserReport>(userReportEmpty);

/**
 * The world whose admins just got a report, for the short "Report sent" note shown once the popup closes; undefined
 * when there is no note.
 */
export const reportSentToastStore = writable<string | undefined>(undefined);
