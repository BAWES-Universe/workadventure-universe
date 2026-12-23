import { writable } from "svelte/store";
import type { Readable } from "svelte/store";
import { botApiService } from "../../../external-modules/bots/services/BotApiService";
import { readOwnPosition } from "../BrickVisitStore";
import { parseRoomVisits, parseVisitSettings, type RoomVisits, type VisitSettings } from "./RoomVisit";

/** What the Bricks page shows about room Bricks visiting. Undefined until Orbit answered, or when it can't be told. */
const visits = writable<RoomVisits | undefined>(undefined);
export const roomVisitsStore: Readable<RoomVisits | undefined> = { subscribe: visits.subscribe };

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
        if (mine === newest) visits.set(answer);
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
export async function readVisitSetup(brickId: string): Promise<VisitSetup | undefined> {
    const roomUrl = botApiService.getRoomId();
    if (!roomUrl) return undefined;
    try {
        const answer = (await botApiService.getRoomVisitSetup(brickId, roomUrl)) as { text?: unknown } | null;
        if (typeof answer?.text !== "string") return undefined;
        return { text: answer.text, ...parseVisitSettings(answer) };
    } catch (error) {
        console.warn("Could not read a visit's setup", error);
        return undefined;
    }
}

export async function saveVisitSetup(brickId: string, setup: VisitSetup): Promise<boolean> {
    const roomUrl = botApiService.getRoomId();
    if (!roomUrl) return false;
    try {
        await botApiService.saveRoomVisitSetup(brickId, roomUrl, setup);
        return true;
    } catch (error) {
        console.warn("Could not save a visit's setup", error);
        return false;
    }
}

/** What "Bring" ends in: it walks here, the place was asked, or why not. */
export type BringRoomBrickOutcome = "visiting" | "not_yet" | "asked" | "out" | "off" | "not_taken" | "failed";

export async function bringRoomBrick(brickId: string): Promise<BringRoomBrickOutcome> {
    const roomUrl = botApiService.getRoomId();
    if (!roomUrl) return "failed";
    try {
        const answer = (await botApiService.startRoomVisit(brickId, roomUrl)) as { state?: unknown } | null;
        await loadRoomVisits();
        if (answer?.state === "asked") return "asked";
        if (answer?.state !== "visiting") return "failed";
        const present = await botApiService.syncVisitingBrick(readOwnPosition());
        return present === true ? "visiting" : "not_yet";
    } catch (error) {
        const reason = (error as { reason?: unknown } | undefined)?.reason;
        await loadRoomVisits();
        if (reason === "out" || reason === "off" || reason === "not_taken") return reason;
        console.warn("Could not bring a room Brick", error);
        return "failed";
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

/** A host's yes or no (no also sends a visitor home). False when it could not be said. */
export async function answerRoomVisit(recordId: string, yes: boolean): Promise<boolean> {
    const roomUrl = botApiService.getRoomId();
    if (!roomUrl) return false;
    try {
        await botApiService.answerRoomVisit(recordId, roomUrl, yes);
        return true;
    } catch (error) {
        console.warn("Could not answer a visiting Brick", error);
        return false;
    } finally {
        await loadRoomVisits();
    }
}

/** "Ask to draft": the text, or why there is none (`limit` is the person's own reply limit). Nothing is saved. */
export type VisitDraft = { text: string } | { problem: "limit" | "nothing" | "failed" };

export async function draftVisitText(brickId: string): Promise<VisitDraft> {
    try {
        const answer = (await botApiService.draftRoomVisitText(brickId)) as { text?: unknown } | null;
        return typeof answer?.text === "string" && answer.text ? { text: answer.text } : { problem: "failed" };
    } catch (error) {
        const status = (error as { status?: number } | undefined)?.status;
        if (status === 402) return { problem: "limit" };
        if (status === 409) return { problem: "nothing" };
        console.warn("Could not draft a visit's text", error);
        return { problem: "failed" };
    }
}
