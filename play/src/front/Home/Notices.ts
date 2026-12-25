import type { Readable } from "svelte/store";
import { derived, writable } from "svelte/store";
import { z } from "zod";
import type { TranslationFunctions } from "../../i18n/i18n-types";
import { parseBotToolSignIn, toolSignInSince } from "../Chat/Bots/BotToolSignIn";
import { botApiService } from "../external-modules/bots/services/BotApiService";
import { orbitAttentionCountStore } from "../Stores/OrbitAttentionStore";

const keyFixShape = z.object({
    kind: z.literal("ai-key"),
    id: z.string(),
    name: z.string(),
    reason: z.enum(["rejected", "credit", "model", "errors", "stopped"]).catch("stopped"),
    /** What answers for the Bricks that use it, until it works again. */
    ifDown: z.enum(["universe-ai", "stop"]),
    since: z.string(),
});
export type KeyFix = z.infer<typeof keyFixShape>;

const signInFixShape = z
    .object({ kind: z.literal("signin"), botId: z.string(), bot: z.string(), lost: z.unknown() })
    .transform((fix) => ({ kind: fix.kind, signIn: parseBotToolSignIn(fix, fix.botId, fix.bot) }));

const noticeShape = z.object({
    id: z.string(),
    kind: z.string(),
    title: z.string(),
    body: z.string().catch(""),
    /** Orbit's page that explains it. */
    href: z.string().startsWith("/admin").nullable().catch(null),
    /** What it takes to fix it here. Null when there is nothing to fix. */
    fix: z.union([keyFixShape, signInFixShape]).nullable().catch(null),
});
const answerShape = z.object({ notices: z.array(noticeShape) });
export type Notice = z.infer<typeof noticeShape>;

const askedAgain = writable(0);
/** Something was fixed or put away here: what waits is asked again. */
export function refreshNotices(): void {
    askedAgain.update((times) => times + 1);
}

/**
 * What waits for this person in Orbit: an AI key that stopped, an App that is signed out. Read when it is shown, and again
 * when Orbit counts something else.
 */
export const noticesStore: Readable<Notice[]> = derived(
    [orbitAttentionCountStore, askedAgain],
    (_, set) => {
        let over = false;
        botApiService
            .getMyNotices()
            .then((answer) => {
                const read = answerShape.safeParse(answer);
                if (!over && read.success) set(read.data.notices);
            })
            .catch((error: unknown) => console.info("Could not read your notices", error));
        return () => {
            over = true;
        };
    },
    [] as Notice[]
);

export async function putNoticeAway(notice: Notice): Promise<void> {
    await botApiService.dismissMyNotice(notice.id);
    refreshNotices();
}

/**
 * A notice in the person's own language where there is something to fix; Orbit's own words for the others (`asWritten`, which
 * may run the other way than the page).
 */
export function sayNotice(
    LL: TranslationFunctions,
    locale: string,
    notice: Notice
): { title: string; hint: string; asWritten?: true } {
    const { fix } = notice;
    if (fix?.kind === "ai-key") {
        const words = LL.home.fix;
        return {
            title: words.keyStopped({ key: fix.name }),
            hint: fix.ifDown === "stop" ? words.bricksWait() : words.bricksUseUniverse(),
        };
    }
    if (fix?.kind === "signin" && fix.signIn) {
        const words = LL.chat.toolSignIn;
        const { botName: bot, lost } = fix.signIn;
        const [one] = lost;
        if (lost.length !== 1) return { title: words.titleMany({ count: lost.length }), hint: words.lineMany({ bot }) };
        return {
            title: words.titleOne({ name: one.name }),
            hint: words.lineOne({ time: toolSignInSince(one.since, locale), bot, name: one.name }),
        };
    }
    return { title: notice.title, hint: notice.body, asWritten: true };
}

/** Why the key stopped, and since when. */
export function sayWhyKeyStopped(LL: TranslationFunctions, locale: string, fix: KeyFix): string {
    const words = LL.home.fix;
    const when = toolSignInSince(fix.since, locale);
    if (fix.reason === "rejected") return words.refusedSince({ when });
    if (fix.reason === "credit") return words.noCreditSince({ when });
    if (fix.reason === "model") return words.noModelSince({ when });
    return words.silentSince({ when });
}
