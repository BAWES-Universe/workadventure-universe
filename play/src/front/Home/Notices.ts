import type { Readable } from "svelte/store";
import { readable } from "svelte/store";
import { z } from "zod";
import { botApiService } from "../external-modules/bots/services/BotApiService";
import { orbitAttentionCountStore } from "../Stores/OrbitAttentionStore";

const noticeShape = z.object({
    id: z.string(),
    kind: z.string(),
    title: z.string(),
    body: z.string().catch(""),
    /** Orbit's page that explains it. */
    href: z.string().startsWith("/admin").nullable().catch(null),
});
const answerShape = z.object({ notices: z.array(noticeShape) });
export type Notice = z.infer<typeof noticeShape>;

/**
 * What waits for this person in Orbit, each with its page: an AI key that stopped, an App that is signed out. Read when
 * it is shown, and again when Orbit counts something else.
 */
export const noticesStore: Readable<Notice[]> = readable<Notice[]>([], (set) => {
    let over = false;
    const unsubscribe = orbitAttentionCountStore.subscribe(() => {
        botApiService
            .getMyNotices()
            .then((answer) => {
                const read = answerShape.safeParse(answer);
                if (!over && read.success) set(read.data.notices);
            })
            .catch((error: unknown) => console.info("Could not read your notices", error));
    });
    return () => {
        over = true;
        unsubscribe();
    };
});
