import { get, writable } from "svelte/store";
import type { Readable } from "svelte/store";
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import { parseBrickVisit, type BringAlongOutcome } from "./BrickVisit";
import { bringBrickAlong } from "./BrickVisitStore";
import { myBricksByChatId } from "./MyBricksStore";
import type { BrickVisitDid } from "./BrickVisitField";

/** Why a "come" did not work, by message id: the line under that reply says it. */
export interface ComeFailure {
    outcome: BringAlongOutcome;
    place: string;
}

const failures = writable<ReadonlyMap<string, ComeFailure>>(new Map());
export const comeFailures: Readable<ReadonlyMap<string, ComeFailure>> = { subscribe: failures.subscribe };

const done = new Set<string>();

async function placeNow(brickId: string): Promise<string> {
    const roomUrl = botApiService.getRoomId();
    if (!roomUrl) return "";
    const answer = await botApiService
        .getBrickVisit(brickId, roomUrl)
        .then(parseBrickVisit)
        .catch(() => undefined);
    return answer?.place ?? "";
}

/**
 * A Brick's reply saying it comes, just arrived, in the tab the person wrote from: only for their own Brick, in that
 * Brick's own chat, and once.
 */
export async function comeFromChat(
    messageId: string,
    sender: string,
    visit: BrickVisitDid,
    members: readonly string[]
): Promise<void> {
    if (visit.did !== "come" || done.has(messageId)) return;
    if (get(myBricksByChatId).get(sender)?.id !== visit.brickId || members.length !== 2 || !members.includes(sender))
        return;
    done.add(messageId);
    const outcome = await bringBrickAlong(visit.brickId);
    if (outcome === undefined) return;
    // The place is named in the line: asked of Orbit when the reply did not say, as the Brick's page does
    const place = visit.place ?? (outcome === "not_taken" ? await placeNow(visit.brickId) : "");
    failures.update((all) => new Map(all).set(messageId, { outcome, place }));
}
