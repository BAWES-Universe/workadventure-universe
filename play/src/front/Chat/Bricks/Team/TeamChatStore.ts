import * as Sentry from "@sentry/svelte";
import { derived, get, writable } from "svelte/store";
import type { Readable } from "svelte/store";
import { botApiService } from "../../../external-modules/bots/services/BotApiService";
import { LL } from "../../../../i18n/i18n-svelte";
import { gameManager } from "../../../Phaser/Game/GameManager";
import { warningMessageStore } from "../../../Stores/ErrorStore";
import { bricksPageOpenStore } from "../../Stores/ChatStore";
import { showRoom } from "../../Utils";
import type { BrickCard } from "../Brick";
import { myBricksStore, myTeamBricksStore, sharedAsCard } from "../MyBricksStore";
import { refusalCode } from "./Team";

/**
 * The team chat of a shared Brick (step 2): one room everyone in the Brick reads. Which room is a Brick's team chat is
 * what Orbit says (or the bot server, asked to open it), never what a room says of itself.
 */

/**
 * Rooms opened from here before the list of Bricks was read again, by room id: the Brick, and the room the list named for
 * it then. Once the list names another room for the Brick, the list is newer and this one is let go.
 */
const openedHere = writable<ReadonlyMap<string, { brickId: string; listed: string | undefined }>>(new Map());

/** The team chats the person is in, by room id: each drawn as its Brick. */
export const teamChatBricks: Readable<ReadonlyMap<string, BrickCard>> = derived(
    [myBricksStore, myTeamBricksStore, openedHere],
    ([$own, $team, $opened]) => {
        const byId = new Map<string, BrickCard>();
        for (const shared of $team.shared) byId.set(shared.id, sharedAsCard(shared));
        for (const brick of $own ?? []) byId.set(brick.id, brick);
        const rooms = new Map<string, BrickCard>();
        const opened = [...$opened]
            .filter(([, one]) => $team.teamChats.get(one.brickId) === one.listed)
            .map(([roomId, one]) => [roomId, one.brickId] as const);
        const known = [...opened, ...[...$team.teamChats].map(([botId, roomId]) => [roomId, botId] as const)];
        for (const [roomId, botId] of known) {
            const brick = byId.get(botId);
            if (brick) rooms.set(roomId, brick);
        }
        return rooms;
    }
);

/** The Brick whose team chat is being opened right now: a second tap on it does nothing more. */
const opening = writable<string | undefined>(undefined);
/** Counts the opens asked for: the latest one is what the person wants to see. */
let asked = 0;
export const openingTeamChat: Readable<string | undefined> = { subscribe: opening.subscribe };

/** The person chose another chat: one still being opened is no longer shown when it arrives. */
export function cancelTeamChatOpen(): void {
    asked++;
    opening.set(undefined);
}

/**
 * Opens the Brick's team chat: the bot server makes it the first time, puts the person in it, and it is joined and shown.
 * False when it could not be opened; the person is told why. Another Brick's chat asked for meanwhile wins, and this one
 * then does nothing more.
 */
export async function openTeamChat(brickId: string): Promise<boolean> {
    if (get(opening) === brickId) return true;
    const mine = ++asked;
    opening.set(brickId);
    try {
        const answer = (await botApiService.openTeamChat(brickId)) as { roomId?: unknown } | null;
        const roomId = answer?.roomId;
        if (typeof roomId !== "string") throw new Error("The bot server named no team chat");
        const listed = get(myTeamBricksStore).teamChats.get(brickId);
        openedHere.update(
            (rooms) =>
                new Map([...[...rooms].filter(([, one]) => one.brickId !== brickId), [roomId, { brickId, listed }]])
        );
        if (mine !== asked) return true;
        const connection = await gameManager.getChatConnection();
        const room = await connection.joinRoom(roomId);
        if (mine !== asked) return true;
        if (!room) throw new Error("The team chat could not be joined");
        bricksPageOpenStore.set(false);
        showRoom(room);
        return true;
    } catch (error) {
        console.warn("Could not open a team chat", error);
        if (mine !== asked) return true;
        const words = get(LL).chat.brick.team;
        if (refusalCode(error) === "not_shared") {
            warningMessageStore.addWarningMessage(words.teamChatNotYet());
        } else {
            Sentry.captureException(error);
            warningMessageStore.addWarningMessage(words.teamChatFailed());
        }
        return false;
    } finally {
        if (mine === asked) opening.set(undefined);
    }
}
