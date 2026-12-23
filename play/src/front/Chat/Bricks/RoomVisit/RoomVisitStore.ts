import { writable } from "svelte/store";
import type { Readable } from "svelte/store";
import { botApiService } from "../../../external-modules/bots/services/BotApiService";
import { readOwnPosition, RETRY_SYNC_MS } from "../BrickVisitStore";
import { parseRoomVisits, parseVisitSettings, type RoomVisits, type VisitSettings } from "./RoomVisit";

/**
 * What the Bricks page shows about room Bricks visiting, with the room it was read for: everything done from the page is
 * done for that room, even if the person has walked on since. Undefined until Orbit answered, or when it can't be told.
 */
export type LoadedRoomVisits = RoomVisits & { roomUrl: string };
const visits = writable<LoadedRoomVisits | undefined>(undefined);
export const roomVisitsStore: Readable<LoadedRoomVisits | undefined> = { subscribe: visits.subscribe };

/** Which read is the latest, so a slow one never puts an older answer back over a newer one. */
let newest = 0;

/** Reads the list for the room the person is in. Resolves either way; a failure keeps what was read for this room. */
export async function loadRoomVisits(): Promise<void> {
    const roomUrl = botApiService.getRoomId();
    const mine = ++newest;
    if (!roomUrl) {
        visits.set(undefined);
        return;
    }
    try {
        const answer = parseRoomVisits(await botApiService.listRoomVisits(roomUrl));
        if (mine === newest) visits.set(answer ? { ...answer, roomUrl } : undefined);
    } catch (error) {
        // A guest has no room Bricks, and an Orbit without them says not found: the page shows nothing about them
        console.warn("Could not read the room Bricks", error);
        if (mine === newest) visits.set(undefined);
    }
}

export interface VisitSetup extends VisitSettings {
    text: string;
}

/** What is written and set for this place. Undefined when it could not be read. */
export async function readVisitSetup(brickId: string, roomUrl: string): Promise<VisitSetup | undefined> {
    try {
        const answer = (await botApiService.getRoomVisitSetup(brickId, roomUrl)) as { text?: unknown } | null;
        if (typeof answer?.text !== "string") return undefined;
        return { text: answer.text, ...parseVisitSettings(answer) };
    } catch (error) {
        console.warn("Could not read a visit's setup", error);
        return undefined;
    }
}

/**
 * Keeps what is written and set. `asked`: a world that had said yes is asked again because of it. A Brick standing now is
 * read again at once. Undefined when it could not be saved.
 */
export async function saveVisitSetup(
    brickId: string,
    roomUrl: string,
    setup: VisitSetup
): Promise<{ asked: boolean } | undefined> {
    try {
        const answer = (await botApiService.saveRoomVisitSetup(brickId, roomUrl, setup)) as {
            recordId?: unknown;
            asked?: unknown;
        } | null;
        if (typeof answer?.recordId === "string") await botApiService.tellBrickChanged(answer.recordId);
        return { asked: answer?.asked === true };
    } catch (error) {
        console.warn("Could not save a visit's setup", error);
        return undefined;
    }
}

/** What "Bring" ends in: it walks here, the place was asked, or why not (`wait` says until when). */
export type BringRoomBrickOutcome =
    | { result: "visiting" | "not_yet" | "asked" | "out" | "off" | "not_taken" | "too_many" | "failed" }
    | { result: "wait"; retryAt: string };

export async function bringRoomBrick(brickId: string, roomUrl: string): Promise<BringRoomBrickOutcome> {
    try {
        const answer = (await botApiService.startRoomVisit(brickId, roomUrl)) as { state?: unknown } | null;
        await loadRoomVisits();
        if (answer?.state === "asked") return { result: "asked" };
        if (answer?.state !== "visiting") return { result: "failed" };
        // Said only once the bot server says the Brick is on the map; asked once more, as it may be a moment behind
        let present = await botApiService.syncVisitingBrick(readOwnPosition());
        if (present !== true) {
            await new Promise<void>((resolve) => {
                setTimeout(resolve, RETRY_SYNC_MS);
            });
            present = await botApiService.syncVisitingBrick(readOwnPosition());
        }
        return { result: present === true ? "visiting" : "not_yet" };
    } catch (error) {
        const { reason, retryAt } = (error ?? {}) as { reason?: unknown; retryAt?: unknown };
        await loadRoomVisits();
        if (reason === "out" || reason === "off" || reason === "not_taken" || reason === "too_many") {
            return { result: reason };
        }
        if (reason === "wait" && typeof retryAt === "string") return { result: "wait", retryAt };
        console.warn("Could not bring a room Brick", error);
        return { result: "failed" };
    }
}

export async function endRoomVisit(brickId: string): Promise<boolean> {
    try {
        await botApiService.endRoomVisit(brickId);
        await loadRoomVisits();
        if ((await botApiService.syncVisitingBrick(undefined, { ending: true })) === undefined) {
            await botApiService.syncVisitingBrick(undefined, { ending: true });
        }
        return true;
    } catch (error) {
        console.warn("Could not end a room Brick's visit", error);
        return false;
    }
}

/** Takes back the ask waiting at this place. False when it could not be. */
export async function cancelRoomVisitAsk(brickId: string, roomUrl: string): Promise<boolean> {
    try {
        await botApiService.cancelRoomVisitAsk(brickId, roomUrl);
        return true;
    } catch (error) {
        console.warn("Could not take back an ask to visit", error);
        return false;
    } finally {
        await loadRoomVisits();
    }
}

/**
 * A host's yes (for the version they were shown) or no (no also sends a visitor home, at once). `changed`: what they saw is
 * no longer what is asked, and the list, read again, shows what is.
 */
export async function answerRoomVisit(
    recordId: string,
    roomUrl: string,
    yes: boolean,
    version: string
): Promise<"done" | "changed" | "failed"> {
    try {
        await botApiService.answerRoomVisit(recordId, roomUrl, yes, version);
        if (!yes) await botApiService.tellBrickChanged(recordId);
        return "done";
    } catch (error) {
        if ((error as { reason?: unknown } | undefined)?.reason === "changed") return "changed";
        console.warn("Could not answer a visiting Brick", error);
        return "failed";
    } finally {
        await loadRoomVisits();
    }
}

/** "Ask to draft": the text, or why there is none (`limit` is the person's own reply limit). Nothing is saved. */
export type VisitDraft = { text: string } | { problem: "limit" | "nothing" | "failed" };

export async function draftVisitText(brickId: string, roomUrl: string): Promise<VisitDraft> {
    try {
        const answer = (await botApiService.draftRoomVisitText(brickId, roomUrl)) as { text?: unknown } | null;
        return typeof answer?.text === "string" && answer.text ? { text: answer.text } : { problem: "failed" };
    } catch (error) {
        const status = (error as { status?: number } | undefined)?.status;
        if (status === 402) return { problem: "limit" };
        if (status === 409) return { problem: "nothing" };
        console.warn("Could not draft a visit's text", error);
        return { problem: "failed" };
    }
}
