import { Subject } from "rxjs";
import { get, readable, writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProximityChatRoom } from "../ProximityChatRoom";
import type { ProximityChatMessage } from "../ProximityChatRoom";
import type { SpaceInterface, SpaceUserExtended } from "../../../../Space/SpaceInterface";
import type { SpaceRegistryInterface } from "../../../../Space/SpaceRegistry/SpaceRegistryInterface";
import type { RemotePlayersRepository } from "../../../../Phaser/Game/RemotePlayersRepository";

// The front reads its configuration from window.env at import time.
vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

vi.mock("../../../../Phaser/Game/GameManager", () => {
    return {
        gameManager: {
            getCurrentGameScene: () => ({ playSound: () => undefined }),
        },
    };
});

vi.mock("../../../../Phaser/Entity/CharacterLayerManager", () => {
    return {
        CharacterLayerManager: {
            wokaBase64(): Promise<string> {
                return Promise.resolve("");
            },
        },
    };
});

vi.mock("../../../../Api/IframeListener", () => {
    return {
        iframeListener: {
            newChatMessageWritingStatusStream: { subscribe: () => ({ unsubscribe: () => undefined }) },
            startListeningToStreamInBubbleStream: { subscribe: () => ({ unsubscribe: () => undefined }) },
            stopListeningToStreamInBubbleStream: { subscribe: () => ({ unsubscribe: () => undefined }) },
            sendLeaveProximityMeetingEvent: () => undefined,
            sendJoinProximityMeetingEvent: () => undefined,
            sendParticipantJoinProximityMeetingEvent: () => undefined,
            sendParticipantLeaveProximityMeetingEvent: () => undefined,
            sendUserInputChat: () => undefined,
        },
    };
});

// Joining a bubble with someone shows a notification: keep it out of the test environment.
vi.mock("../../../../Notification/NotificationManager", () => {
    return {
        notificationManager: {
            createNotification: () => undefined,
        },
    };
});

vi.mock("../../../../WebRtc/AudioStream/ScriptingOutputAudioStreamManager", () => {
    return {
        ScriptingOutputAudioStreamManager: class {
            close(): void {}
        },
    };
});

vi.mock("../../../../WebRtc/AudioStream/ScriptingInputAudioStreamManager", () => {
    return {
        ScriptingInputAudioStreamManager: class {
            close(): void {}
        },
    };
});

type PublicEvent = { sender: string } & Record<string, unknown>;

function createFakeSpace() {
    const publicEvents = new Map<string, Subject<PublicEvent>>();
    const eventSubject = (name: string) => {
        let subject = publicEvents.get(name);
        if (!subject) {
            subject = new Subject<PublicEvent>();
            publicEvents.set(name, subject);
        }
        return subject;
    };
    const space = {
        destroyed: false,
        usersStore: writable(new Map<string, SpaceUserExtended>()),
        observeUserJoined: new Subject<SpaceUserExtended>(),
        observeUserLeft: new Subject<SpaceUserExtended>(),
        onLeaveSpace: new Subject<void>(),
        observePublicEvent: (name: string) => eventSubject(name).asObservable(),
        observePrivateEvent: (name: string) => eventSubject(name).asObservable(),
        emitPublicMessage: vi.fn(),
        emitPrivateMessage: vi.fn(),
        getName: () => "bubble",
        getUsers: () => Promise.resolve(get(space.usersStore)),
    };
    const emit = (name: string, event: PublicEvent) => eventSubject(name).next(event);
    return { space, emit };
}

function spaceUser(spaceUserId: string, name: string, uuid: string, tags: string[] = []): SpaceUserExtended {
    return {
        spaceUserId,
        name,
        uuid,
        tags,
        pictureStore: readable(undefined),
        reactiveUser: { availabilityStatus: readable(0) },
    } as unknown as SpaceUserExtended;
}

const BOT_ID = "0b7c1d2e-1111-4222-8333-944455556666";

describe("Nearby chat @ mentions", () => {
    let room: ProximityChatRoom;
    let fake: ReturnType<typeof createFakeSpace>;

    const everyone = (...extra: SpaceUserExtended[]) =>
        new Map<string, SpaceUserExtended>(
            [spaceUser("room_1", "Me", "a"), spaceUser("room_3", "Sara", "b"), ...extra].map((user) => [
                user.spaceUserId,
                user,
            ])
        );
    const salma = () => spaceUser("room_9", "Salma", `bot-${BOT_ID}`, ["bot"]);
    const lines = () =>
        (Array.from(get(room.messages)) as ProximityChatMessage[]).filter(
            (message) => !message.session && !message.botTip
        );

    beforeEach(async () => {
        fake = createFakeSpace();
        const spaceRegistry = {
            joinSpace: () => Promise.resolve(fake.space as unknown as SpaceInterface),
            leaveSpace: () => Promise.resolve(),
        } as unknown as SpaceRegistryInterface;
        room = new ProximityChatRoom(
            "room_1",
            spaceRegistry,
            { newChatMessageWritingStatusStream: new Subject() },
            { getPlayers: () => new Map() } as unknown as RemotePlayersRepository,
            { playBubbleInSound: vi.fn(), playBubbleOutSound: vi.fn() },
            () => undefined
        );
        fake.space.usersStore.set(everyone(salma()));
        await room.joinSpace("bubble", []);
    });

    afterEach(() => {
        room.destroy();
    });

    it("lists the bot first, then the people, and never this tab's own avatar", () => {
        expect(get(room.mentionables).map((candidate) => [candidate.name, candidate.isBot])).toEqual([
            ["Salma", true],
            ["Sara", false],
        ]);
    });

    it("sends the ids of the people picked with the words, and shows them as chips on the sender's own line", () => {
        room.sendMentioning("@Salma hello", [{ id: "room_9", name: "Salma" }]);

        const sent = fake.space.emitPublicMessage.mock.calls[0][0].spaceMessage;
        expect(sent.message).toBe("@Salma hello");
        expect(sent.mentions).toEqual(["room_9"]);
        expect(get(lines()[lines().length - 1].content).mentions).toEqual([{ id: "room_9", name: "Salma", me: false }]);
    });

    it("sends and draws the first 20 distinct picks in a nearby line", () => {
        const picks = Array.from({ length: 21 }, (_, index) => ({ id: `room_${index + 10}`, name: `P${index}` }));
        room.sendMentioning(picks.map((pick) => `@${pick.name}`).join(" "), [picks[0], ...picks]);

        const ids = picks.slice(0, 20).map((pick) => pick.id);
        expect(fake.space.emitPublicMessage.mock.calls[0][0].spaceMessage.mentions).toEqual(ids);
        expect(get(lines()[lines().length - 1].content).mentions?.map((pick) => pick.id)).toEqual(ids);
    });

    it("sends a plain line with no mentions, never guessed from the words", () => {
        room.sendMessage("hello @Salma");

        expect(fake.space.emitPublicMessage.mock.calls[0][0].spaceMessage.mentions).toEqual([]);
        expect(get(lines()[lines().length - 1].content).mentions).toBeUndefined();
    });

    it("lights a line that mentions this person, and only that", () => {
        fake.emit("spaceMessage", {
            sender: "room_3",
            spaceMessage: { message: "@Me look", name: "Sara", id: "m-1", mentions: ["room_1"] },
        });
        fake.emit("spaceMessage", {
            sender: "room_3",
            spaceMessage: { message: "@Salma look", name: "Sara", id: "m-2", mentions: ["room_9"] },
        });

        const [first, second] = lines();
        expect(first.mentionsMe).toBe(true);
        expect(get(first.content).mentions?.[0].me).toBe(true);
        expect(second.mentionsMe).toBeFalsy();
        expect(get(second.content).mentions?.[0].me).toBe(false);
    });

    it("keeps an @ in the words that no mention backs as plain words", () => {
        fake.emit("spaceMessage", {
            sender: "room_3",
            spaceMessage: { message: "@Me look", name: "Sara", id: "m-3", mentions: [] },
        });

        expect(lines()[0].mentionsMe).toBeFalsy();
        expect(get(lines()[0].content).mentions).toBeUndefined();
    });

    it("tells how to talk to a bot once, when it is in a bubble with others", () => {
        const tips = () =>
            (Array.from(get(room.messages)) as ProximityChatMessage[]).filter((message) => message.botTip);
        expect(tips()).toHaveLength(1);
        expect(tips()[0].botTip?.bot).toEqual({ id: "room_9", name: "Salma" });
        // Another person arriving does not repeat it
        fake.space.usersStore.set(everyone(salma(), spaceUser("room_5", "Omar", "c")));
        fake.space.observeUserJoined.next(spaceUser("room_5", "Omar", "c"));
        expect(tips()).toHaveLength(1);
    });

    describe("a bot did not read a line", () => {
        const sendLine = () => {
            room.sendMessage("hey Salma are you there?");
            return fake.space.emitPublicMessage.mock.calls[0][0].spaceMessage.id as string;
        };
        const botSays = (messageId: string, sender = salma()) =>
            fake.emit("botNotRead", { sender, botNotRead: { botId: BOT_ID, botName: "Salma", messageId } } as never);

        it("puts the note under the sender's line, and Ask sends it again with the bot mentioned", () => {
            const id = sendLine();
            botSays(id);

            const mine = lines()[lines().length - 1];
            expect(get(mine.notRead)?.bot).toEqual({ id: "room_9", name: "Salma" });

            fake.space.emitPublicMessage.mockClear();
            room.askAgain(mine);
            expect(get(mine.notRead)).toBeUndefined();
            const again = fake.space.emitPublicMessage.mock.calls[0][0].spaceMessage;
            expect(again.message).toBe("hey @Salma are you there?");
            expect(again.mentions).toEqual(["room_9"]);
        });

        it("uses the name the bubble shows for the bot, never a name the bot sent", () => {
            const id = sendLine();
            fake.emit("botNotRead", {
                sender: salma(),
                botNotRead: { botId: BOT_ID, botName: "Khalid", messageId: id },
            } as never);
            const mine = lines()[lines().length - 1];
            expect(get(mine.notRead)?.bot.name).toBe("Salma");
            fake.space.emitPublicMessage.mockClear();
            room.askAgain(mine);
            expect(fake.space.emitPublicMessage.mock.calls[0][0].spaceMessage.message).not.toContain("Khalid");
        });

        it("sends nothing, and takes Ask away, when other people are in the bubble now than when the line was said", () => {
            const id = sendLine();
            botSays(id);
            const mine = lines()[lines().length - 1];
            expect(get(mine.notRead)?.canAsk).toBe(true);

            fake.space.usersStore.set(everyone(salma(), spaceUser("room_5", "Omar", "c")));
            // Ask goes away as soon as someone arrives, not only when it is pressed
            expect(get(mine.notRead)?.canAsk).toBe(false);
            fake.space.emitPublicMessage.mockClear();
            room.askAgain(mine);
            expect(fake.space.emitPublicMessage).not.toHaveBeenCalled();
            expect(get(mine.notRead)?.canAsk).toBe(false);
        });

        it("offers Ask again when the people the line was said to are the ones in the bubble again", () => {
            const id = sendLine();
            botSays(id);
            const mine = lines()[lines().length - 1];
            fake.space.usersStore.set(everyone(salma(), spaceUser("room_5", "Omar", "c")));
            expect(get(mine.notRead)?.canAsk).toBe(false);
            fake.space.usersStore.set(everyone(salma()));
            expect(get(mine.notRead)?.canAsk).toBe(true);
        });

        it("goes away with Got it, and sends nothing", () => {
            const id = sendLine();
            botSays(id);
            const mine = lines()[lines().length - 1];

            fake.space.emitPublicMessage.mockClear();
            room.dismissNotRead(mine);
            expect(get(mine.notRead)).toBeUndefined();
            expect(fake.space.emitPublicMessage).not.toHaveBeenCalled();
        });

        it("is not shown under someone else's line", () => {
            fake.emit("spaceMessage", {
                sender: "room_3",
                spaceMessage: { message: "Salma?", name: "Sara", id: "m-9", mentions: [] },
            });
            botSays("m-9");

            expect(get(lines()[0].notRead)).toBeUndefined();
        });

        it("is taken only from the bot it names", () => {
            const id = sendLine();
            botSays(id, spaceUser("room_3", "Sara", "b"));

            expect(get(lines()[lines().length - 1].notRead)).toBeUndefined();
        });
    });
});
