import { writable } from "svelte/store";
import { z } from "zod";
import type { TranslationFunctions } from "../../i18n/i18n-types";
import { botApiService } from "../external-modules/bots/services/BotApiService";

const glanceShape = z.object({
    worlds: z.number(),
    apps: z.object({ connected: z.number(), signedOut: z.number() }),
    aiKeys: z.object({ saved: z.number(), stopped: z.number() }),
    /** Who sees which room you are in. */
    shareRoom: z.enum(["everyone", "members", "friends", "nobody"]),
    /** Which first steps are done. Null once they put them away, or where Orbit doesn't say. */
    firstSteps: z.object({ room: z.boolean(), invite: z.boolean(), star: z.boolean() }).nullable().catch(null),
});
export type Glance = z.infer<typeof glanceShape>;

/** How your own things stand, as You says it beside each of them. The last answer stays until the next one is here. */
export const glanceStore = writable<Glance | undefined>(undefined);

export async function refreshGlance(): Promise<void> {
    const read = glanceShape.safeParse(await botApiService.getMyGlance());
    if (read.success) glanceStore.set(read.data);
}

/** What stands beside Connected Apps and AI keys: what needs you, else how many there are, else nothing. */
export function sayApps(LL: TranslationFunctions, { apps }: Glance): string {
    if (apps.signedOut > 0) return LL.home.you.signedOut(apps.signedOut);
    return apps.connected > 0 ? LL.home.you.appCount(apps.connected) : "";
}
export function sayKeys(LL: TranslationFunctions, { aiKeys }: Glance): string {
    if (aiKeys.stopped > 0) return LL.home.you.stopped(aiKeys.stopped);
    return aiKeys.saved > 0 ? LL.home.you.keyCount(aiKeys.saved) : "";
}
