import { Subject } from "rxjs";
import { get, writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProximityChatRoom, type ProximityChatMessage } from "../ProximityChatRoom";
import type { SpaceInterface, SpaceUserExtended } from "../../../../Space/SpaceInterface";
import type { SpaceRegistryInterface } from "../../../../Space/SpaceRegistry/SpaceRegistryInterface";
import type { RemotePlayersRepository } from "../../../../Phaser/Game/RemotePlayersRepository";
import { blackListManager } from "../../../../WebRtc/BlackListManager";
import { botFeeling } from "../../../Bots/BotMood";
import { VOICE_SIGN_MS, voiceForMeStore } from "../../../Bots/VoiceForMe";
import { chatVisibilityStore } from "../../../../Stores/ChatStore";
import { selectedRoomStore } from "../../../Stores/SelectRoomStore";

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
            sendUserInputChat: () => undefined,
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
    const events = new Map<string, Subject<PublicEvent>>();
    const eventSubject = (name: string) => {
        let subject = events.get(name);
        if (!subject) {
            subject = new Subject<PublicEvent>();
            events.set(name, subject);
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
    };
    const emit = (name: string, event: PublicEvent) => eventSubject(name).next(event);
    return { space, emit };
}

const BOT_ID = "0b7c1d2e-1111-4222-8333-944455556666";
const nora = {
    spaceUserId: "room_9",
    name: "Nora",
    uuid: `bot-${BOT_ID}`,
    tags: ["bot"],
} as unknown as SpaceUserExtended;
const sara = { spaceUserId: "room_3", name: "Sara", uuid: "u-sara", tags: [] } as unknown as SpaceUserExtended;
const hears = (state: string, text: string, turnId = "1-1", sender = nora, botId = BOT_ID) => ({
    sender,
    spaceName: "bubble",
    botVoiceDraft: { botId, botName: "Nora", turnId, state, text, reason: "" },
});

describe("ProximityChatRoom: what a voice bot hears this person say (#1664)", () => {
    let room: ProximityChatRoom;
    let fake: ReturnType<typeof createFakeSpace>;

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
        await room.joinSpace("bubble", [], true);
    });

    afterEach(() => room.destroy());

    const emit = (event: ReturnType<typeof hears>) => fake.emit("botVoiceDraft", event as unknown as PublicEvent);
    const drafts = () => get(room.voiceDrafts);
    /** What went out to the others in the bubble as a chat line. */
    const sent = () =>
        fake.space.emitPublicMessage.mock.calls
            .map(([event]) => event)
            .filter((event) => event.$case === "spaceMessage")
            .map((event) => event.spaceMessage);
    // The chat's own markers (someone joining, a divider) are not lines
    const lines = () =>
        ([...room.messages] as ProximityChatMessage[]).filter(
            (message) => message.session === undefined && message.type === "proximity"
        );

    it("shows their words as a live draft that fills in place, and sends nothing while they talk", () => {
        emit(hears("live", "Actually which"));
        emit(hears("live", "Actually which of them"));
        expect(drafts()).toEqual([
            {
                botId: BOT_ID,
                botName: "Nora",
                botSpaceUserId: nora.spaceUserId,
                turnId: "1-1",
                state: "live",
                text: "Actually which of them",
            },
        ]);
        expect(sent()).toEqual([]);
        expect(lines()).toEqual([]);
    });

    it("sends one normal line from them, with the bot and the turn named, when every word came through", () => {
        emit(hears("live", "Actually which"));
        emit(hears("final", "Actually which of them replied this week"));
        expect(drafts()).toEqual([]);
        expect(sent()).toHaveLength(1);
        expect(sent()[0]).toMatchObject({
            message: "Actually which of them replied this week",
            spoken: { botId: BOT_ID, turnId: "1-1" },
        });
        // It is their own line in their chat, with the mic mark
        expect(lines()).toHaveLength(1);
        expect(lines()[0].isMyMessage).toBe(true);
        expect(lines()[0].spoken).toBe(true);
        expect(get(lines()[0].content).body).toBe("Actually which of them replied this week");
    });

    it("sends a typed line without any mark of speech", () => {
        room.sendMessage("typed hello");
        expect(sent()[0].spoken).toBeUndefined();
        expect(lines()[0].spoken).toBeFalsy();
    });

    it("lets a typed line win over unfinished speech: its words go to the message box, not sent", () => {
        const toBox: string[] = [];
        const watching = room.voiceWordsForComposer.subscribe((words) => toBox.push(words));
        emit(hears("live", "Actually which"));
        room.sendMessage("typed hello");
        expect(drafts()[0].state).toBe("held");
        emit(hears("live", "Actually which of them"));
        expect(toBox).toEqual([]);
        emit(hears("final", "Actually which of them replied"));
        expect(sent().map((line) => line.message)).toEqual(["typed hello"]);
        expect(drafts()).toEqual([]);
        expect(toBox).toEqual(["Actually which of them replied"]);
        watching.unsubscribe();
    });

    it("offers back words that did not come through: Edit, Send or Discard, and nothing is sent by itself", () => {
        emit(hears("live", "one two"));
        emit(hears("lost", "one two three"));
        expect(drafts()).toEqual([
            {
                botId: BOT_ID,
                botName: "Nora",
                botSpaceUserId: nora.spaceUserId,
                turnId: "1-1",
                state: "lost",
                text: "one two three",
            },
        ]);
        expect(sent()).toEqual([]);
        expect(lines()).toEqual([]);
        // Late words of that stretch change nothing
        emit(hears("final", "one two three four"));
        expect(sent()).toEqual([]);
        expect(drafts()[0].text).toBe("one two three");

        room.sendVoiceDraft("1-1", BOT_ID);
        expect(sent()).toHaveLength(1);
        expect(sent()[0]).toMatchObject({ message: "one two three", spoken: { botId: BOT_ID, turnId: "1-1" } });
        expect(drafts()).toEqual([]);
    });

    it("lets them discard lost words, or edit them in the message box", () => {
        emit(hears("lost", "one two", "1-1"));
        emit(hears("lost", "three four", "1-2"));
        room.discardVoiceDraft("1-1", BOT_ID);
        expect(drafts().map((draft) => draft.turnId)).toEqual(["1-2"]);
        expect(room.editVoiceDraft("1-2", BOT_ID)).toBe("three four");
        expect(drafts()).toEqual([]);
        expect(sent()).toEqual([]);
    });

    it("requests a review Send privately by id alone and only posts the confirmed line once", () => {
        fake.space.usersStore.set(new Map([[nora.spaceUserId, nora]]));
        const review = hears("review", "was this for me?");
        review.botVoiceDraft.reason = "uncertain";
        emit(review);
        expect(drafts()[0]).toMatchObject({ state: "review", reason: "uncertain" });
        room.sendVoiceDraft("1-1", "wrong-bot");
        // Nothing but whether the card can be seen
        expect(
            fake.space.emitPrivateMessage.mock.calls.filter(([event]) => !event.voiceModeChoice?.cardSeenTurn)
        ).toEqual([]);
        room.sendVoiceDraft("1-1", BOT_ID);
        expect(fake.space.emitPrivateMessage).toHaveBeenCalledWith(
            expect.objectContaining({
                $case: "voiceModeChoice",
                voiceModeChoice: expect.objectContaining({ confirmVoiceTurn: "1-1" }),
            }),
            nora.spaceUserId
        );
        expect(JSON.stringify(fake.space.emitPrivateMessage.mock.calls)).not.toContain("was this for me?");
        expect(sent()).toHaveLength(0);
        emit(hears("confirmed", ""));
        emit(hears("confirmed", ""));
        emit(hears("final", "late words"));
        expect(sent()).toHaveLength(1);
        expect(sent()[0]).toMatchObject({ message: "was this for me?", spoken: { botId: BOT_ID, turnId: "1-1" } });
    });

    const chooseThenFourMore = () => {
        fake.space.usersStore.set(new Map([[nora.spaceUserId, nora]]));
        const review = hears("review", "send me");
        review.botVoiceDraft.reason = "uncertain";
        emit(review);
        room.sendVoiceDraft("1-1", BOT_ID);
        for (const turn of ["1-2", "1-3", "1-4", "1-5"]) emit(hears("retracted", "", turn));
    };
    /** What this person's game told the bot about the draft they chose. */
    const discarded = () =>
        fake.space.emitPrivateMessage.mock.calls.filter(([event]) => event.voiceModeChoice?.discardVoiceTurn === "1-1");

    it("posts a chosen draft once when the yes comes after four later stretches", () => {
        chooseThenFourMore();
        expect(discarded()).toHaveLength(0);
        emit(hears("confirmed", ""));
        emit(hears("confirmed", ""));
        expect(sent()).toHaveLength(1);
        expect(sent()[0]).toMatchObject({ message: "send me", spoken: { botId: BOT_ID, turnId: "1-1" } });
    });

    it("posts nothing when they discard it after four later stretches", () => {
        chooseThenFourMore();
        room.discardVoiceDraft("1-1", BOT_ID);
        expect(discarded()).toHaveLength(1);
        emit(hears("confirmed", ""));
        expect(sent()).toEqual([]);
    });

    describe("a line the bot was not sure was for it", () => {
        const waiting = (byVoice: boolean, turnId = "1-1", text = "open the door") => {
            const review = hears("review", text, turnId);
            review.botVoiceDraft.reason = "uncertain";
            return { ...review, botVoiceDraft: { ...review.botVoiceDraft, byVoice } };
        };
        /** What this person's game told the bot about seeing the card. */
        const told = () =>
            fake.space.emitPrivateMessage.mock.calls
                .map(([event]) => event.voiceModeChoice)
                .filter((choice) => choice?.cardSeenTurn)
                .map((choice) => [choice.cardSeenTurn, choice.cardInView]);

        beforeEach(() => {
            fake.space.usersStore.set(new Map([[nora.spaceUserId, nora]]));
            chatVisibilityStore.set(false);
            selectedRoomStore.set(undefined);
        });
        afterEach(() => {
            vi.useRealTimers();
            chatVisibilityStore.set(false);
            selectedRoomStore.set(undefined);
        });

        it("never opens the chat: a sign shows on the Voice button, and the bot hears the card is unseen", () => {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
            emit(waiting(true));
            expect(get(chatVisibilityStore)).toBe(false);
            expect(get(selectedRoomStore)).toBeUndefined();
            expect(told()).toEqual([["1-1", false]]);
            expect(get(voiceForMeStore)).toMatchObject({
                botSpaceUserId: nora.spaceUserId,
                botName: "Nora",
                byVoice: true,
                waiting: 1,
            });
            vi.advanceTimersByTime(VOICE_SIGN_MS);
            expect(get(voiceForMeStore)).toBeUndefined();
        });

        it("opens the card on their tap, tells the bot it is in view, and takes the sign away", () => {
            emit(waiting(true));
            get(voiceForMeStore)?.open();
            expect(get(chatVisibilityStore)).toBe(true);
            expect(get(selectedRoomStore)).toBe(room);
            expect(told().at(-1)).toEqual(["1-1", true]);
            expect(get(voiceForMeStore)).toBeUndefined();
            chatVisibilityStore.set(false);
            expect(told().at(-1)).toEqual(["1-1", false]);
        });

        it("counts two that wait, and keeps both when a spoken yes starts or stops sending one", () => {
            emit(waiting(true));
            emit(waiting(false, "1-2", "close the window"));
            emit(waiting(false, "1-1"));
            expect(drafts().map((draft) => [draft.turnId, !!draft.byVoice])).toEqual([
                ["1-1", false],
                ["1-2", false],
            ]);
            expect(get(voiceForMeStore)).toMatchObject({ byVoice: false, waiting: 2 });
            // Redrawn, not thrown away: the bot is told to discard nothing
            expect(
                fake.space.emitPrivateMessage.mock.calls.filter(
                    ([event]) => event.voiceModeChoice?.discardVoiceTurn !== undefined
                )
            ).toEqual([]);
        });

        it("has no sign for one line that a yes can no longer send, and keeps its card for a tap", () => {
            emit(waiting(true));
            emit(waiting(false));
            expect(get(voiceForMeStore)).toBeUndefined();
            expect(drafts().map((draft) => draft.state)).toEqual(["review"]);
            emit(waiting(true));
            expect(get(voiceForMeStore)).toMatchObject({ byVoice: true });
        });

        it("posts the words their card shows when they said yes out loud, once", () => {
            emit(waiting(true));
            const confirmed = hears("confirmed", "");
            confirmed.botVoiceDraft.reason = "voice";
            emit(confirmed);
            emit(confirmed);
            expect(sent()).toHaveLength(1);
            expect(sent()[0]).toMatchObject({ message: "open the door", spoken: { botId: BOT_ID, turnId: "1-1" } });
            expect(get(voiceForMeStore)).toBeUndefined();
        });

        it("posts nothing on a confirmation nobody tapped for or said", () => {
            emit(waiting(true));
            emit(hears("confirmed", ""));
            expect(sent()).toEqual([]);
        });

        it("takes the sign away when the bot clears the line, as it does when their microphone stops", () => {
            emit(waiting(true));
            emit(hears("cleared", ""));
            expect(get(voiceForMeStore)).toBeUndefined();
            expect(drafts()).toEqual([]);
        });
    });

    it("revokes a pending Send on Discard and ignores a later confirmation", () => {
        fake.space.usersStore.set(new Map([[nora.spaceUserId, nora]]));
        const review = hears("review", "check this");
        review.botVoiceDraft.reason = "unavailable";
        emit(review);
        room.sendVoiceDraft("1-1", BOT_ID);
        room.discardVoiceDraft("1-1", BOT_ID);
        expect(fake.space.emitPrivateMessage).toHaveBeenLastCalledWith(
            expect.objectContaining({ voiceModeChoice: expect.objectContaining({ discardVoiceTurn: "1-1" }) }),
            nora.spaceUserId
        );
        emit(hears("confirmed", ""));
        emit(hears("final", "late words"));
        expect(drafts()).toEqual([]);
        expect(sent()).toEqual([]);
    });

    it("tells the bot nothing about a draft that only fills in or was lost, which it keeps no copy of", () => {
        fake.space.usersStore.set(new Map([[nora.spaceUserId, nora]]));
        emit(hears("live", "one"));
        emit(hears("live", "one two"));
        emit(hears("lost", "one two"));
        room.discardVoiceDraft("1-1", BOT_ID);
        expect(fake.space.emitPrivateMessage).not.toHaveBeenCalled();
    });

    it("takes a bot's unfinished card away when the bot leaves, and keeps words that were lost", () => {
        fake.space.usersStore.set(new Map([[nora.spaceUserId, nora]]));
        emit(hears("lost", "offered back"));
        emit(hears("live", "still going", "1-2"));
        emit(hears("checking", "", "1-2"));
        fake.space.observeUserLeft.next(nora);
        expect(drafts()).toEqual([expect.objectContaining({ state: "lost", text: "offered back" })]);
    });

    it("clears a draft the bot says there is nothing to keep of", () => {
        emit(hears("live", "um"));
        emit(hears("cleared", ""));
        expect(drafts()).toEqual([]);
    });

    it("shows nothing from a person, from a bot about another bot, or from a bot this person blocked", () => {
        emit(hears("live", "fake", "1-1", sara, "someone"));
        emit(hears("live", "fake", "1-2", nora, "another-bot"));
        blackListManager.blackList(nora.uuid);
        try {
            emit(hears("live", "blocked", "1-3"));
        } finally {
            blackListManager.cancelBlackList(nora.uuid);
        }
        expect(drafts()).toEqual([]);
    });

    it("ignores an event with parts missing", () => {
        fake.emit("botVoiceDraft", {
            sender: nora,
            botVoiceDraft: { botId: BOT_ID, botName: "Nora", turnId: "", state: "live", text: "x" },
        } as unknown as PublicEvent);
        expect(drafts()).toEqual([]);
    });

    it("lets go of everything when they leave the bubble: no words are theirs to send there any more", async () => {
        emit(hears("lost", "one two"));
        await room.leaveSpace("bubble");
        expect(drafts()).toEqual([]);
    });

    it("shows another person's spoken line with the mic mark, and a typed one without", () => {
        const message = (text: string, spoken?: { botId: string; turnId: string }) => ({
            sender: "room_3",
            spaceMessage: {
                message: text,
                characterTextures: [],
                name: "Sara",
                galleryUrls: [],
                fileNames: [],
                spoken,
            },
        });
        fake.emit("spaceMessage", message("said out loud", { botId: BOT_ID, turnId: "9-1" }) as unknown as PublicEvent);
        fake.emit("spaceMessage", message("typed") as unknown as PublicEvent);
        expect(lines().map((line) => [get(line.content).body, line.spoken === true])).toEqual([
            ["said out loud", true],
            ["typed", false],
        ]);
    });

    describe("a voice bot's voice stopped because someone spoke over it (#1665)", () => {
        const stream = (responseId: string, extra: Record<string, unknown> = {}, sender = nora) => ({
            sender: sender.spaceUserId,
            spaceName: "bubble",
            spaceStreamMessage: { responseId, token: "", isFinal: true, isError: false, reset: false, ...extra },
        });
        const emitStream = (event: ReturnType<typeof stream>) =>
            fake.emit("spaceStreamMessage", event as unknown as PublicEvent);
        const reply = (responseId: string, text: string, sender = nora) =>
            emitStream(stream(responseId, { finalContent: text }, sender));
        const botLines = () => lines().filter((line) => !line.isMyMessage);

        it("marks the reply that was cut off, and nothing else, without touching its words", () => {
            reply("r-1", "A long answer.");
            reply("r-2", "Another answer.");
            const [first, second] = botLines();
            expect(get(first.stoppedBySpeech)).toBe(false);
            emitStream(stream("r-1", { stoppedBySpeech: true }));
            expect(get(first.stoppedBySpeech)).toBe(true);
            expect(get(second.stoppedBySpeech)).toBe(false);
            expect(get(first.content).body).toBe("A long answer.");
            // Still two lines: the mark is not a new message
            expect(botLines()).toHaveLength(2);
        });

        it("marks it in the same way for a greeting streamed word by word", () => {
            emitStream(stream("g-1", { token: "Welcome ", isFinal: false }));
            emitStream(stream("g-1", { token: "", finalContent: "Welcome back!" }));
            emitStream(stream("g-1", { stoppedBySpeech: true }));
            const [greeting] = botLines();
            expect(get(greeting.stoppedBySpeech)).toBe(true);
            expect(get(greeting.content).body).toBe("Welcome back!");
        });

        it("tells the Brick's tile to end its speaking pose, once, and only for the bot that wrote the reply", () => {
            reply("r-1", "A long answer.");
            const quiet = () => get(botFeeling(nora.spaceUserId))?.quietSeq ?? 0;
            const before = quiet();
            emitStream(stream("r-1", { stoppedBySpeech: true }, sara));
            emitStream(
                stream("r-1", { stoppedBySpeech: true }, { ...nora, spaceUserId: "room_5" } as SpaceUserExtended)
            );
            expect(quiet()).toBe(before);
            emitStream(stream("r-1", { stoppedBySpeech: true }));
            expect(quiet()).toBeGreaterThan(before);
        });

        it("believes only the bot that wrote the reply", () => {
            reply("r-1", "A long answer.");
            emitStream(
                stream("r-1", { stoppedBySpeech: true }, { ...nora, spaceUserId: "room_5" } as SpaceUserExtended)
            );
            emitStream(stream("r-1", { stoppedBySpeech: true }, sara));
            expect(get(botLines()[0].stoppedBySpeech)).toBe(false);
        });

        it("ignores a reply it never saw, and does not make a message of the mark", () => {
            emitStream(stream("nobody", { stoppedBySpeech: true }));
            expect(botLines()).toEqual([]);
        });

        it("marks a reply the bot kept from other people's ears, and which of the two happened (#1993)", () => {
            reply("r-1", "Your interview is at 10.");
            reply("r-2", "And your salary is 1,200.");
            const [first, second] = botLines();
            expect(get(first.keptQuiet)).toBe("");
            emitStream(stream("r-1", { keptQuiet: "unsaid" }));
            emitStream(stream("r-2", { keptQuiet: "stopped" }));
            expect(get(first.keptQuiet)).toBe("unsaid");
            expect(get(second.keptQuiet)).toBe("stopped");
            // Not the line for a reply someone spoke over, the words untouched, and no new message
            expect(get(first.stoppedBySpeech)).toBe(false);
            expect(get(first.content).body).toBe("Your interview is at 10.");
            expect(botLines()).toHaveLength(2);
        });

        it("believes only the bot that wrote the reply about that too, and only the two words it may send", () => {
            reply("r-1", "Your interview is at 10.");
            emitStream(stream("r-1", { keptQuiet: "unsaid" }, sara));
            emitStream(stream("r-1", { keptQuiet: "<b>anything</b>" }));
            emitStream(stream("r-1", { keptQuiet: "" }));
            emitStream(stream("nobody", { keptQuiet: "unsaid" }));
            expect(get(botLines()[0].keptQuiet)).toBe("");
            expect(botLines()).toHaveLength(1);
        });

        it("knows which reply each bot line is, and makes no message of a reply being heard (round 8)", () => {
            emitStream(stream("r-1", { speaking: true }));
            emitStream(stream("r-1", { speaking: false }));
            expect(botLines()).toEqual([]);
            reply("r-1", "A long answer.");
            emitStream(stream("r-1", { speaking: true }));
            expect(botLines()).toHaveLength(1);
            expect(botLines()[0].voiceReply).toEqual({ responseId: "r-1", botSpaceUserId: nora.spaceUserId });
            expect(get(botLines()[0].content).body).toBe("A long answer.");
        });
    });
});
