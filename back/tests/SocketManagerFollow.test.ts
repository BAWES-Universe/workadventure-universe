import type { Mock } from "vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServerToClientMessage } from "@workadventure/messages";
import {
    GuideAnswer,
    GuideTripReason,
    GuideTripState,
    JoinRoomMessage,
    PositionMessage_Direction,
} from "@workadventure/messages";
import { FOLLOW_REQUEST_TIMEOUT_MS } from "@workadventure/shared-utils";
import { GameRoom } from "../src/Model/GameRoom";
import type { User, UserSocket } from "../src/Model/User";
import { socketManager } from "../src/Services/SocketManager";

type Write = Mock<(message: ServerToClientMessage) => boolean>;

const writes = new Map<UserSocket, Write>();

function createMockUserSocket(): UserSocket {
    const write: Write = vi.fn();
    const socket = {
        writable: true,
        write,
    } as unknown as UserSocket;
    writes.set(socket, write);
    return socket;
}

function writesOf(user: User): Write {
    const write = writes.get(user.socket);
    if (write === undefined) {
        throw new Error("Not a mock socket");
    }
    return write;
}

function createJoinRoomMessage(uuid: string, x: number, y: number): JoinRoomMessage {
    return JoinRoomMessage.fromPartial({
        userUuid: uuid,
        IPAddress: "10.0.0.2",
        name: uuid,
        roomId: "https://play.workadventu.re/_/global/localhost/test.json",
        positionMessage: {
            x,
            y,
            direction: PositionMessage_Direction.DOWN,
            moving: false,
        },
    } as const);
}

async function createRoom(): Promise<GameRoom> {
    return GameRoom.create(
        "https://play.workadventu.re/_/global/localhost/test.json",
        () => {},
        () => {},
        160,
        160,
        () => {},
        () => {},
        () => {},
        () => {},
        () => {},
        () => {},
        () => {}
    );
}

/** Three standing together: one bubble. A trip's guide is a bot, so those tests name their leader as one. */
async function createBubble(
    leaderUuid = "leader"
): Promise<{ room: GameRoom; leader: User; first: User; second: User }> {
    const room = await createRoom();
    const leader = await room.join(createMockUserSocket(), createJoinRoomMessage(leaderUuid, 100, 100));
    const first = await room.join(createMockUserSocket(), createJoinRoomMessage("first", 101, 100));
    const second = await room.join(createMockUserSocket(), createJoinRoomMessage("second", 100, 101));
    expect(leader.group).toBeDefined();
    expect(first.group).toBe(leader.group);
    expect(second.group).toBe(leader.group);
    return { room, leader, first, second };
}

function sent(user: User, $case: NonNullable<ServerToClientMessage["message"]>["$case"]): unknown[] {
    return writesOf(user)
        .mock.calls.map(([message]) => message.message)
        .filter((message) => message?.$case === $case);
}

function clearSent(...users: User[]): void {
    for (const user of users) {
        writesOf(user).mockClear();
    }
}

function ask(room: GameRoom, leader: User): void {
    socketManager.handleFollowRequestMessage(room, leader, { leader: leader.id, forceFollow: false, people: [] });
}

function answerYes(room: GameRoom, follower: User, leader: User): void {
    socketManager.handleFollowConfirmationMessage(room, follower, { leader: leader.id, follower: follower.id });
}

function abort(room: GameRoom, sender: User, leader: User): void {
    socketManager.handleFollowAbortMessage(room, sender, {
        leader: leader.id,
        follower: sender === leader ? 0 : sender.id,
    });
}

describe("SocketManager follow requests", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("asks everyone else in the bubble", async () => {
        const { room, leader, first, second } = await createBubble();
        clearSent(leader, first, second);

        ask(room, leader);

        expect(sent(first, "followRequestMessage")).toEqual([
            {
                $case: "followRequestMessage",
                followRequestMessage: { leader: leader.id, forceFollow: false, people: [] },
            },
        ]);
        expect(sent(second, "followRequestMessage")).toHaveLength(1);
        expect(sent(leader, "followRequestMessage")).toHaveLength(0);
    });

    it("takes the question away from everyone asked when the leader cancels before anyone answers", async () => {
        const { room, leader, first, second } = await createBubble();
        ask(room, leader);
        clearSent(leader, first, second);

        abort(room, leader, leader);

        const cancelled = { $case: "followAbortMessage", followAbortMessage: { leader: leader.id, follower: 0 } };
        expect(sent(first, "followAbortMessage")).toEqual([cancelled]);
        expect(sent(second, "followAbortMessage")).toEqual([cancelled]);
    });

    it("ignores a yes that arrives after the leader cancelled", async () => {
        const { room, leader, first } = await createBubble();
        ask(room, leader);
        abort(room, leader, leader);
        clearSent(leader, first);

        answerYes(room, first, leader);

        expect(leader.hasFollowers()).toBe(false);
        expect(first.following).toBeUndefined();
        expect(sent(leader, "followConfirmationMessage")).toHaveLength(0);
        // The late answerer is told the request is over, in case their screen already shows them following.
        expect(sent(first, "followAbortMessage")).toEqual([
            { $case: "followAbortMessage", followAbortMessage: { leader: leader.id, follower: 0 } },
        ]);
    });

    it("ignores a yes that arrives after the time is up", async () => {
        vi.useFakeTimers();
        const { room, leader, first } = await createBubble();
        ask(room, leader);

        vi.advanceTimersByTime(FOLLOW_REQUEST_TIMEOUT_MS + 5_000);
        answerYes(room, first, leader);

        expect(leader.hasFollowers()).toBe(false);
        expect(first.following).toBeUndefined();
    });

    it("keeps the request open for the others when one says no", async () => {
        const { room, leader, first, second } = await createBubble();
        ask(room, leader);
        clearSent(leader, first, second);

        abort(room, first, leader);
        expect(sent(leader, "followAbortMessage")).toEqual([
            { $case: "followAbortMessage", followAbortMessage: { leader: leader.id, follower: first.id } },
        ]);

        answerYes(room, second, leader);
        expect(second.following).toBe(leader);
        expect(sent(leader, "followConfirmationMessage")).toHaveLength(1);
    });

    it("lets everyone who said yes go, and tells only those still deciding that it was cancelled", async () => {
        const { room, leader, first, second } = await createBubble();
        ask(room, leader);
        answerYes(room, first, leader);
        clearSent(leader, first, second);

        abort(room, leader, leader);

        expect(first.following).toBeUndefined();
        expect(sent(first, "followAbortMessage")).toEqual([
            { $case: "followAbortMessage", followAbortMessage: { leader: leader.id, follower: first.id } },
        ]);
        expect(sent(second, "followAbortMessage")).toEqual([
            { $case: "followAbortMessage", followAbortMessage: { leader: leader.id, follower: 0 } },
        ]);

        // And a yes from the one still deciding comes too late.
        answerYes(room, second, leader);
        expect(second.following).toBeUndefined();
    });

    /** A guide asks the one who asked, then the others. */
    const askOneThenOthers = (room: GameRoom, leader: User, first: User, second: User) => {
        const named = (forceFollow: boolean, people: number[]) =>
            socketManager.handleFollowRequestMessage(room, leader, { leader: leader.id, forceFollow, people });
        named(true, [first.id]);
        named(false, [second.id]);
    };

    it("still takes the first one's yes after asking someone else too", async () => {
        const { room, leader, first, second } = await createBubble();
        askOneThenOthers(room, leader, first, second);

        answerYes(room, first, leader);
        answerYes(room, second, leader);

        expect(first.following).toBe(leader);
        expect(second.following).toBe(leader);

        abort(room, leader, leader);
        expect(first.following).toBeUndefined();
        expect(second.following).toBeUndefined();
    });

    it("lets go of and tells everyone asked in either request when the leader stops", async () => {
        const { room, leader, first, second } = await createBubble();
        askOneThenOthers(room, leader, first, second);
        clearSent(leader, first, second);

        abort(room, leader, leader);

        const cancelled = { $case: "followAbortMessage", followAbortMessage: { leader: leader.id, follower: 0 } };
        expect(sent(first, "followAbortMessage")).toEqual([cancelled]);
        expect(sent(second, "followAbortMessage")).toEqual([cancelled]);
        answerYes(room, first, leader);
        answerYes(room, second, leader);
        expect(leader.hasFollowers()).toBe(false);
    });

    it("does not bring back a request whose time is up", async () => {
        vi.useFakeTimers();
        const { room, leader, first, second } = await createBubble();
        const named = (people: number[]) =>
            socketManager.handleFollowRequestMessage(room, leader, { leader: leader.id, forceFollow: false, people });
        named([first.id]);
        vi.advanceTimersByTime(FOLLOW_REQUEST_TIMEOUT_MS + 5_000);
        named([second.id]);

        answerYes(room, first, leader);

        expect(first.following).toBeUndefined();
    });

    it("saying no to one leader does not stop following another", async () => {
        const { room, leader, first, second } = await createBubble();
        ask(room, second);
        answerYes(room, first, second);
        expect(first.following).toBe(second);

        ask(room, leader);
        abort(room, first, leader);

        expect(first.following).toBe(second);
    });
});

describe("SocketManager guide trips", () => {
    const trip = (person: User, state: GuideTripState = GuideTripState.GUIDE_GOING) => ({
        guide: 9999,
        person: person.id,
        tripId: "trip",
        state,
        reason: GuideTripReason.GUIDE_NO_REASON,
        place: "x".repeat(150),
        x: 500,
        y: 500,
    });
    const stop = (guide: User) => ({ guide: guide.id, tripId: "trip", answer: GuideAnswer.GUIDE_STOP, person: 0 });

    async function createTrip() {
        const bubble = await createBubble("bot-leader");
        const stranger = await bubble.room.join(createMockUserSocket(), createJoinRoomMessage("stranger", 900, 900));
        socketManager.handleGuideTripMessage(bubble.room, bubble.leader, trip(bubble.first));
        return { ...bubble, stranger };
    }

    it("says who it is from itself, and cuts a long place name", async () => {
        const { leader, first } = await createTrip();

        expect(sent(first, "guideTripMessage")).toEqual([
            {
                $case: "guideTripMessage",
                guideTripMessage: { ...trip(first), guide: leader.id, place: "x".repeat(100) },
            },
        ]);
    });

    it("takes a trip only from a bot: a person cannot pose as a guide", async () => {
        const { room, leader, first } = await createBubble();

        socketManager.handleGuideTripMessage(room, leader, trip(first));

        expect(sent(first, "guideTripMessage")).toHaveLength(0);
        expect(leader.guideTrip).toBeUndefined();
    });

    it("drops a message to someone outside the bubble, and a stranger's answer", async () => {
        const { room, leader, second, stranger } = await createTrip();

        socketManager.handleGuideTripMessage(room, leader, { ...trip(stranger), tripId: "other" });
        socketManager.handleGuideTripMessage(room, stranger, trip(second));
        socketManager.handleGuideAnswerMessage(room, stranger, stop(leader));
        socketManager.handleGuideAnswerMessage(room, second, stop(leader));

        expect(sent(stranger, "guideTripMessage")).toHaveLength(0);
        expect(sent(second, "guideTripMessage")).toHaveLength(0);
        expect(sent(leader, "guideAnswerMessage")).toHaveLength(0);
    });

    it("still reaches the person guided once they are out of the bubble, and takes their Stop", async () => {
        const { room, leader, first } = await createTrip();
        room.updatePosition(first, { x: 900, y: 100, direction: "down", moving: false });
        expect(first.group).not.toBe(leader.group);

        socketManager.handleGuideTripMessage(room, leader, trip(first, GuideTripState.GUIDE_WAITING));
        socketManager.handleGuideAnswerMessage(room, first, stop(leader));

        expect(sent(first, "guideTripMessage")).toHaveLength(2);
        expect(sent(leader, "guideAnswerMessage")).toHaveLength(1);
    });

    it("tells the person guided when the guide leaves, and only them", async () => {
        const { room, leader, first, second } = await createTrip();
        clearSent(first, second);

        room.leave(leader);

        expect(sent(first, "guideTripMessage")).toMatchObject([
            { guideTripMessage: { guide: leader.id, tripId: "trip", state: GuideTripState.GUIDE_LEFT } },
        ]);
        expect(sent(second, "guideTripMessage")).toHaveLength(0);
    });

    it("forgets the trip when the person guided leaves", async () => {
        const { room, leader, first } = await createTrip();

        room.leave(first);

        expect(leader.guideTrip).toBeUndefined();
    });

    describe('"Go with" on a Brick\'s card', () => {
        const come = (guide: User) => ({
            guide: guide.id,
            tripId: "offer",
            answer: GuideAnswer.GUIDE_COME,
            person: 9999,
        });
        const coming = (person: User, state = GuideTripState.GUIDE_COMING) => ({
            ...trip(person, state),
            tripId: "offer",
        });

        async function createInvite() {
            const bubble = await createBubble();
            const { room } = bubble;
            const brick = await room.join(createMockUserSocket(), createJoinRoomMessage("bot-nora", 900, 900));
            const visitor = await room.join(createMockUserSocket(), createJoinRoomMessage("visitor", 400, 900));
            return { ...bubble, brick, visitor };
        }

        it("reaches the Brick with who the server says tapped, and lets its trip reach them from afar", async () => {
            const { room, brick, visitor } = await createInvite();
            socketManager.handleGuideTripMessage(room, brick, coming(visitor));
            expect(sent(visitor, "guideTripMessage")).toHaveLength(0);

            socketManager.handleGuideAnswerMessage(room, visitor, come(brick));
            expect(sent(brick, "guideAnswerMessage")).toEqual([
                { $case: "guideAnswerMessage", guideAnswerMessage: { ...come(brick), person: visitor.id } },
            ]);
            socketManager.handleGuideTripMessage(room, brick, coming(visitor));
            socketManager.handleGuideAnswerMessage(room, visitor, {
                guide: brick.id,
                tripId: "offer",
                answer: GuideAnswer.GUIDE_STOP,
                person: 0,
            });

            expect(sent(visitor, "guideTripMessage")).toHaveLength(1);
            expect(sent(brick, "guideAnswerMessage")).toHaveLength(2);
        });

        const askNamed = (room: GameRoom, guide: User, ...people: User[]) =>
            socketManager.handleFollowRequestMessage(room, guide, {
                leader: guide.id,
                forceFollow: true,
                people: people.map((person) => person.id),
            });

        it("asks the person who invited it by name from afar, and nobody else outside its bubble", async () => {
            const { room, brick, visitor, first } = await createInvite();
            socketManager.handleGuideAnswerMessage(room, visitor, come(brick));

            ask(room, brick);
            expect(sent(visitor, "followRequestMessage")).toHaveLength(0);

            askNamed(room, brick, visitor, first);
            expect(sent(visitor, "followRequestMessage")).toHaveLength(1);
            expect(sent(first, "followRequestMessage")).toHaveLength(0);

            answerYes(room, visitor, brick);
            expect(visitor.following).toBe(brick);
        });

        it("leaves the followers of the bubble they are leaving alone", async () => {
            const { room, brick, leader, first, second } = await createInvite();
            ask(room, leader);
            answerYes(room, second, leader);
            socketManager.handleGuideAnswerMessage(room, first, come(brick));
            askNamed(room, brick, first);

            answerYes(room, first, brick);

            expect(first.following).toBe(brick);
            expect(second.following).toBe(leader);
        });

        it("cannot invite a person, only a Brick", async () => {
            const { room, leader, visitor } = await createInvite();

            socketManager.handleGuideAnswerMessage(room, visitor, come(leader));
            socketManager.handleGuideTripMessage(room, leader, coming(visitor));

            expect(sent(leader, "guideAnswerMessage")).toHaveLength(0);
            expect(sent(visitor, "guideTripMessage")).toHaveLength(0);
        });

        it("keeps the trip the Brick is on when it says no to someone else", async () => {
            const { room, brick, visitor, first } = await createInvite();
            socketManager.handleGuideAnswerMessage(room, first, come(brick));
            socketManager.handleGuideTripMessage(room, brick, trip(first));
            socketManager.handleGuideAnswerMessage(room, visitor, come(brick));

            socketManager.handleGuideTripMessage(room, brick, coming(visitor, GuideTripState.GUIDE_LEFT));

            expect(sent(visitor, "guideTripMessage")).toHaveLength(1);
            expect(brick.guideTrip?.person).toBe(first.id);
            expect(brick.guideInvitedBy.has(visitor.id)).toBe(false);
        });
    });
});
