import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { Subject } from "rxjs";
import { FOLLOW_REQUEST_TIMEOUT_MS } from "@workadventure/shared-utils";
import { GuideTripReason, GuideTripState } from "@workadventure/messages";
// vi.mock() calls are hoisted above these imports: the store loads without the game and the popups.
import {
    clearGuide,
    closeGuide,
    endGuide,
    guideTripStore,
    receiveGuideTrip,
    FOLLOW_NOTE_DURATION_MS,
    followAskedStore,
    followNoteStore,
    followRequestStartedAtStore,
    followRoleStore,
    followStateStore,
    followUsersStore,
} from "../../../src/front/Stores/FollowStore";
import { FollowManager } from "../../../src/front/Phaser/Game/FollowManager";

const connection = vi.hoisted(() => ({ emitGuideStop: vi.fn(), emitFollowAbort: vi.fn() }));
vi.mock("../../../src/front/Phaser/Game/GameManager", () => ({
    gameManager: { getCurrentGameScene: () => ({ connection }) },
}));
vi.mock("../../../src/front/Components/PopUp/PopUpFollow.svelte", () => ({ default: {} }));
vi.mock("../../../src/front/Stores/PopupStore", () => ({
    popupStore: { addPopup: vi.fn(), removePopup: vi.fn() },
}));

vi.mock("../../../src/front/Connection/LocalUserStore", () => ({
    localUserStore: { getIgnoreFollowRequests: () => true },
}));
vi.mock("../../../src/front/Api/IframeListener", () => ({
    iframeListener: { registerAnswerer: vi.fn(), unregisterAnswerer: vi.fn() },
}));

const bossman = { userId: 2, name: "Bossman Tester" };
const sara = { userId: 3, name: "Sara" };
const khalid = { userId: 1, name: "Khalid" };

describe("FollowStore", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        followUsersStore.stopFollowing();
        followNoteStore.set(undefined);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe("the leader", () => {
        it("keeps the card while others are still deciding when the first one says no", () => {
            followUsersStore.startRequest([bossman, sara]);

            followUsersStore.removeFollower(bossman.userId);

            expect(get(followStateStore)).toBe("requesting");
            expect(get(followAskedStore).map((person) => person.answer)).toEqual(["declined", "waiting"]);

            followUsersStore.addFollower(sara);

            // Everyone answered and one follows: the card becomes the pill.
            expect(get(followStateStore)).toBe("active");
            expect(get(followUsersStore)).toEqual([sara.userId]);
            expect(get(followRequestStartedAtStore)).toBeUndefined();
        });

        it("shows who follows while waiting for the others, then leads when the time is up", () => {
            followUsersStore.startRequest([bossman, sara]);
            followUsersStore.addFollower(bossman);

            expect(get(followStateStore)).toBe("requesting");
            expect(get(followAskedStore).map((person) => person.answer)).toEqual(["following", "waiting"]);

            vi.advanceTimersByTime(FOLLOW_REQUEST_TIMEOUT_MS);

            expect(get(followStateStore)).toBe("active");
            expect(get(followRoleStore)).toBe("leader");
            expect(get(followUsersStore)).toEqual([bossman.userId]);
        });

        it("keeps a yes that stopped again, and shows no note when nobody is left", () => {
            followUsersStore.startRequest([bossman, sara]);
            followUsersStore.addFollower(bossman);

            followUsersStore.removeFollower(bossman.userId);

            expect(get(followStateStore)).toBe("requesting");
            expect(get(followAskedStore).map((person) => person.answer)).toEqual(["following", "waiting"]);

            vi.advanceTimersByTime(FOLLOW_REQUEST_TIMEOUT_MS);

            expect(get(followStateStore)).toBe("off");
            expect(get(followNoteStore)).toBeUndefined();
        });

        it("says who said no when the only one asked declines", () => {
            followUsersStore.startRequest([bossman]);

            followUsersStore.removeFollower(bossman.userId);

            expect(get(followStateStore)).toBe("off");
            expect(get(followNoteStore)).toEqual({ kind: "saidNo", person: { ...bossman, answer: "declined" } });

            vi.advanceTimersByTime(FOLLOW_NOTE_DURATION_MS);
            expect(get(followNoteStore)).toBeUndefined();
        });

        it("says nobody answered when the time runs out", () => {
            followUsersStore.startRequest([bossman]);
            vi.advanceTimersByTime(FOLLOW_REQUEST_TIMEOUT_MS);

            expect(get(followStateStore)).toBe("off");
            expect(get(followNoteStore)?.kind).toBe("noAnswer");

            followUsersStore.startRequest([bossman, sara]);
            followUsersStore.removeFollower(bossman.userId);
            vi.advanceTimersByTime(FOLLOW_REQUEST_TIMEOUT_MS);

            expect(get(followStateStore)).toBe("off");
            expect(get(followNoteStore)?.kind).toBe("nobodySaidYes");
        });

        it("stops leading once the last follower stops", () => {
            followUsersStore.startRequest([bossman]);
            followUsersStore.addFollower(bossman);
            expect(get(followStateStore)).toBe("active");

            followUsersStore.removeFollower(bossman.userId);

            expect(get(followStateStore)).toBe("off");
            expect(get(followNoteStore)).toBeUndefined();
        });

        it("leads straight away when a script made the others follow", () => {
            followUsersStore.addFollower(bossman);

            expect(get(followStateStore)).toBe("active");
            expect(get(followRoleStore)).toBe("leader");
        });
    });

    describe("the one asked", () => {
        it("closes the question when the time is up", () => {
            followUsersStore.addFollowRequest(khalid);
            expect(get(followStateStore)).toBe("requesting");
            expect(get(followRoleStore)).toBe("follower");

            vi.advanceTimersByTime(FOLLOW_REQUEST_TIMEOUT_MS);

            expect(get(followStateStore)).toBe("off");
            expect(get(followNoteStore)).toEqual({ kind: "timedOut", person: khalid });
        });

        it("closes the question when the leader cancels", () => {
            followUsersStore.addFollowRequest(khalid);

            followUsersStore.endFromLeader(khalid.userId, 0);

            expect(get(followStateStore)).toBe("off");
            expect(get(followNoteStore)).toEqual({ kind: "cancelled", person: khalid });
        });

        it("says the leader stopped leading", () => {
            followUsersStore.addFollowRequest(khalid);
            followUsersStore.follow();
            vi.advanceTimersByTime(FOLLOW_REQUEST_TIMEOUT_MS);
            expect(get(followStateStore)).toBe("active");

            followUsersStore.endFromLeader(khalid.userId, 5);

            expect(get(followStateStore)).toBe("off");
            expect(get(followNoteStore)?.kind).toBe("stoppedLeading");
        });

        it("ignores the end of someone else's request", () => {
            followUsersStore.addFollowRequest(khalid);

            followUsersStore.endFromLeader(sara.userId, 0);

            expect(get(followStateStore)).toBe("requesting");
        });
    });
});

describe("a guided trip", () => {
    const trip = (state: GuideTripState, tripId = "trip", reason = GuideTripReason.GUIDE_NO_REASON) => ({
        guide: 7,
        person: 1,
        tripId,
        state,
        reason,
        place: "Meeting room",
        x: 500,
        y: 500,
    });

    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        followUsersStore.stopFollowing();
        clearGuide();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("shows how the trip is going, and keeps the guide's name once they have left the map", () => {
        receiveGuideTrip(trip(GuideTripState.GUIDE_GOING), "Nora");
        expect(get(guideTripStore)).toMatchObject({ state: "going", name: "Nora", place: "Meeting room" });

        receiveGuideTrip(trip(GuideTripState.GUIDE_LEFT), "");
        expect(get(guideTripStore)).toMatchObject({ state: "left", name: "Nora" });
    });

    it("takes the arrived bar away by itself", () => {
        receiveGuideTrip(trip(GuideTripState.GUIDE_ARRIVED), "Nora");
        vi.advanceTimersByTime(FOLLOW_NOTE_DURATION_MS);

        expect(get(guideTripStore)).toBeUndefined();
    });

    it("lets only a trip setting off replace the one on screen", () => {
        receiveGuideTrip(trip(GuideTripState.GUIDE_GOING, "new"), "Nora");
        receiveGuideTrip(trip(GuideTripState.GUIDE_LEFT, "old"), "Nora");

        expect(get(guideTripStore)).toMatchObject({ tripId: "new", state: "going" });
    });

    it("tells the guide on Stop, stops following them, and ignores what was still on its way", () => {
        receiveGuideTrip(trip(GuideTripState.GUIDE_GOING), "Nora");
        followUsersStore.addFollowRequest({ userId: 7, name: "Nora" });
        followUsersStore.follow();

        endGuide();

        expect(connection.emitGuideStop).toHaveBeenCalledWith(7, "trip");
        expect(connection.emitFollowAbort).toHaveBeenCalled();
        expect(get(followStateStore)).toBe("off");
        receiveGuideTrip(trip(GuideTripState.GUIDE_WAITING), "Nora");
        expect(get(guideTripStore)).toBeUndefined();
    });

    it("closes a finished trip without telling anyone, and clears on leaving the room", () => {
        receiveGuideTrip(trip(GuideTripState.GUIDE_LEFT), "Nora");
        closeGuide();
        expect(get(guideTripStore)).toBeUndefined();
        expect(connection.emitGuideStop).not.toHaveBeenCalled();

        receiveGuideTrip(trip(GuideTripState.GUIDE_GOING, "next"), "Nora");
        clearGuide();
        expect(get(guideTripStore)).toBeUndefined();
    });

    it.each([
        ["while the arrived bar is up", GuideTripState.GUIDE_ARRIVED, () => {}],
        [
            "right after the arrived bar",
            GuideTripState.GUIDE_ARRIVED,
            () => vi.advanceTimersByTime(FOLLOW_NOTE_DURATION_MS),
        ],
        ["after the left bar was closed", GuideTripState.GUIDE_LEFT, closeGuide],
        ["after the guide ended it", GuideTripState.GUIDE_ENDED, () => {}],
    ])("never notes that the guide stopped leading (%s)", (_, state, between) => {
        receiveGuideTrip(trip(GuideTripState.GUIDE_GOING), "Nora");
        followUsersStore.addFollowRequest({ userId: 7, name: "Nora" });
        followUsersStore.follow();
        receiveGuideTrip(trip(state), "Nora");
        between();

        followUsersStore.endFromLeader(7, 1);

        expect(get(followStateStore)).toBe("off");
        expect(get(followNoteStore)).toBeUndefined();
    });

    it("still notes it once the guide's trip is well over", () => {
        receiveGuideTrip(trip(GuideTripState.GUIDE_LEFT), "Nora");
        closeGuide();
        vi.advanceTimersByTime(FOLLOW_NOTE_DURATION_MS);
        followUsersStore.addFollowRequest({ userId: 7, name: "Nora" });
        followUsersStore.follow();

        followUsersStore.endFromLeader(7, 1);

        expect(get(followNoteStore)).toMatchObject({ kind: "stoppedLeading" });
    });
});

describe("with follow requests ignored", () => {
    beforeEach(() => {
        followUsersStore.stopFollowing();
        clearGuide();
    });

    function manager() {
        const followRequestMessageStream = new Subject<{ leader: number; forceFollow: boolean }>();
        const quiet = new Subject();
        const streams = {
            followRequestMessageStream,
            followConfirmationMessageStream: quiet,
            followAbortMessageStream: quiet,
            guideTripMessageStream: quiet,
            emitFollowConfirmation: vi.fn(),
            emitFollowAbort: vi.fn(),
        };
        new FollowManager(
            streams as unknown as ConstructorParameters<typeof FollowManager>[0],
            { getPlayers: () => new Map() } as unknown as ConstructorParameters<typeof FollowManager>[1]
        );
        return { ask: (leader: number) => followRequestMessageStream.next({ leader, forceFollow: true }), streams };
    }

    it("still takes the request of the guide whose trip is on screen, and nobody else's", () => {
        const { ask, streams } = manager();
        ask(7);
        receiveGuideTrip(
            {
                guide: 7,
                person: 1,
                tripId: "trip",
                state: GuideTripState.GUIDE_GOING,
                reason: GuideTripReason.GUIDE_NO_REASON,
                place: "Stage",
                x: 0,
                y: 0,
            },
            "Nora"
        );
        ask(8);
        expect(streams.emitFollowConfirmation).not.toHaveBeenCalled();

        ask(7);
        expect(streams.emitFollowConfirmation).toHaveBeenCalledWith(7);
        expect(get(followStateStore)).toBe("active");
    });
});
