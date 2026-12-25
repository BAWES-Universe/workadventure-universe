import { get } from "svelte/store";
import { botApiService } from "../external-modules/bots/services/BotApiService";
import { glanceStore } from "./Glance";

/** They put the first steps away, here and in Orbit (its own Get started). */
export async function hideFirstSteps(): Promise<void> {
    const before = get(glanceStore);
    glanceStore.update((glance) => glance && { ...glance, firstSteps: null });
    try {
        await botApiService.hideGuidance("getStarted");
    } catch (error) {
        glanceStore.set(before);
        throw error;
    }
}

/** They copied or shared a link to a room: an invitation, though Orbit has no way to see it. */
export function linkWasSent(): void {
    const steps = get(glanceStore)?.firstSteps;
    if (!steps || steps.invite) return;
    glanceStore.update((glance) => glance && { ...glance, firstSteps: { ...steps, invite: true } });
    botApiService
        .hideGuidance("firstInvite")
        .catch((error: unknown) => console.warn("Could not keep that a link was sent", error));
}
