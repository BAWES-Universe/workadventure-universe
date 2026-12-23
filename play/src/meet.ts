import "@fontsource/inter/400.css";
import "@fontsource/inter/600.css";
import "@fontsource/space-grotesk/700.css";
import { get } from "svelte/store";
import LL from "./i18n/i18n-svelte";
import { ABSOLUTE_PUSHER_URL } from "./front/Enum/ComputedConst";
import { MAX_USERNAME_LENGTH } from "./front/Enum/EnvironmentVariable";
import { localeDetector } from "./front/Utils/locales";
import GuestApp from "./front/Meet/GuestApp.svelte";
import { createMeetApi } from "./front/Meet/MeetApi";

/**
 * The page behind a "Meet now" link. It is its own small entry, not the game: no map, no account, no game connection.
 */
// The code follows "#", which the browser does not send with the page's address. Codes need no decoding.
const code = window.location.hash.slice(1);
// Another link opened in the same tab changes only what follows "#": the page starts again for it
window.onhashchange = () => window.location.reload();

// The secret the server gave this browser for this link. A private window that refuses storage still joins, it only
// cannot be recognised when it comes back.
const memory = new Map<string, string>();
const storage = {
    getItem(key: string): string | null {
        try {
            return window.localStorage.getItem(key);
        } catch {
            return memory.get(key) ?? null;
        }
    },
    setItem(key: string, value: string): void {
        try {
            window.localStorage.setItem(key, value);
        } catch {
            memory.set(key, value);
        }
    },
};

localeDetector()
    .catch((error) => console.error("Could not load the language", error))
    .finally(() => {
        document.title = get(LL).meet.privateCall();
        const target = document.getElementById("app");
        if (!target) return;
        new GuestApp({
            target,
            props: {
                code,
                api: createMeetApi(ABSOLUTE_PUSHER_URL),
                storage,
                maxNameLength: MAX_USERNAME_LENGTH,
            },
        });
    });
