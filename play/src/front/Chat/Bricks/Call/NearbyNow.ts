import { derived, readable, type Readable } from "svelte/store";
import { AvailabilityStatus } from "@workadventure/messages";
import { gameSceneStore } from "../../../Stores/GameSceneStore";
import type { NearbyKind } from "./CallRuntime";
import type { Nearby } from "./WalkUpTracker";

export interface NearbyNow {
    kind: NearbyKind;
    people: readonly Nearby[];
    /** Set while the game can't tell who is here: no nearby chat to look at, a bubble still being joined, or one whose members are not listed yet. */
    unsure?: boolean;
}

const nobody: NearbyNow = { kind: "none", people: [], unsure: true };

/** Statuses of a person in a meeting or on a stage, where who else hears them is not known. */
const IN_A_MEETING: ReadonlySet<AvailabilityStatus> = new Set([
    AvailabilityStatus.JITSI,
    AvailabilityStatus.BBB,
    AvailabilityStatus.SPEAKER,
    AvailabilityStatus.LIVEKIT,
    AvailabilityStatus.LISTENER,
]);

/**
 * Whether someone may be beside the person, as far as their own game knows: people in their bubble, a meeting or a
 * stage (their status says so for a meeting that is no space of the game's), or a game that can't tell yet. What a call
 * tells the bot, so a spoken yes sends only when nobody is there.
 */
export const someoneBeside = (now: NearbyNow, status: AvailabilityStatus): boolean =>
    !!now.unsure ||
    now.kind === "meeting" ||
    now.kind === "stream" ||
    now.people.length > 0 ||
    IN_A_MEETING.has(status);

/** The shape of the game's nearby chat that matters here (the real room is passed in from the game scene). */
export interface NearbyRoomLike {
    readonly participants: Readable<
        ReadonlyArray<{ id: string; name: string; bot: boolean; uuid?: string; chatId?: string }>
    >;
    readonly spaceKind: Readable<NearbyKind>;
    /** True while a space is being joined and its kind is not known yet. */
    readonly joiningSpace?: Readable<boolean>;
}

/** Who the person is, by account: another tab or device of the same account is not someone who walked up. */
export interface MyAccount {
    readonly uuid?: string;
    readonly chatId?: string;
}

const isMine = (participant: { uuid?: string; chatId?: string }, me: MyAccount | undefined): boolean =>
    !!me &&
    ((!!participant.uuid && participant.uuid === me.uuid) ||
        (!!participant.chatId && participant.chatId === me.chatId));

/**
 * Who is with the person in the nearby chat right now, and what kind of place it is. People only, never bots (a call is
 * not interrupted by a bot walking up), and in the order the game lists them: nothing about who is nearest or how far.
 */
export function nearbyNowOf(room: NearbyRoomLike, me?: () => MyAccount | undefined): Readable<NearbyNow> {
    const joiningSpace = room.joiningSpace ?? readable(false);
    return derived([room.participants, room.spaceKind, joiningSpace], ([participants, kind, joining]) => ({
        kind,
        people: participants
            .filter((participant) => !participant.bot && !isMine(participant, me?.()))
            .map((participant) => ({
                id: participant.id,
                name: participant.name.trim() || participant.id,
                uuid: participant.uuid,
            })),
        // A bubble always has someone else in it: an empty list is one not filled yet
        ...(joining || (kind === "bubble" && participants.length === 0) ? { unsure: true } : {}),
    }));
}

/**
 * The same for the game's current scene: nobody when there is no scene or no nearby chat yet. `me` says who the person
 * is by account (given by the caller, so this file needs nothing of the game's local storage).
 */
export const nearbyNowFor = (me: () => MyAccount | undefined): Readable<NearbyNow> =>
    derived<typeof gameSceneStore, NearbyNow>(
        gameSceneStore,
        (scene, set) => {
            let room: NearbyRoomLike | undefined;
            try {
                room = scene?.proximityChatRoom;
            } catch {
                // No nearby chat yet: nobody is with the person.
            }
            if (!room) {
                set(nobody);
                return;
            }
            return nearbyNowOf(room, me).subscribe(set);
        },
        nobody
    );
