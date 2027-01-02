import { get, writable } from "svelte/store";
import { Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { carryCall, type CallChatSpace } from "../CallChat";
import { createCallStore, type CallRoom } from "../CallStore";
import { onACallCaption } from "../OnACallCaption";
import type { BotFeeling } from "../../../Bots/BotMood";
import { closeBrickCard, newJobCardKey } from "../../ClosedBrickCards";

const BOT = { spaceUserId: "call_abc", uuid: "bot-b1", name: "Brick" };
const ME = { spaceUserId: "room_7", uuid: "me", name: "Sam" };

function setup(chat: { room?: CallRoom | undefined } = {}) {
    let now = 1_000_000;
    const store = createCallStore(() => now);
    store.start("b1", "Brick");
    const drafts = new Subject<unknown>();
    const replies = new Subject<unknown>();
    const statuses = new Subject<unknown>();
    const emitPrivateMessage = vi.fn();
    const space = {
        observePrivateEvent: (name: string) => (name === "botVoiceStatus" ? statuses : drafts),
        observePublicEvent: () => replies,
        emitPrivateMessage,
        usersStore: writable(
            new Map<string, typeof BOT>([
                [ME.spaceUserId, ME],
                [BOT.spaceUserId, BOT],
            ])
        ),
    } as unknown as CallChatSpace;
    const messages = writable<unknown[]>([]);
    const sendSpoken = vi.fn().mockResolvedValue(true);
    const room = { id: "!dm", messages, sendSpoken } as unknown as CallRoom;
    const stopSpeaking = writable<(() => void) | undefined>(undefined);
    const feeling = writable<BotFeeling | undefined>(undefined);
    const stop = carryCall({
        botId: "b1",
        space,
        room: "room" in chat ? chat.room : room,
        store,
        stopSpeaking,
        feeling,
        now: () => now,
        tickMs: 1000,
    });
    const draft = (turnId: string, state: string, text: string, sender = BOT) =>
        drafts.next({ sender, botVoiceDraft: { botId: "b1", botName: "Brick", turnId, state, text } });
    const reply = (stream: Record<string, unknown>, sender = BOT.spaceUserId) =>
        replies.next({ sender, spaceStreamMessage: { responseId: "r1", ...stream } });
    const status = (state: string, sender = BOT) =>
        statuses.next({ sender, botVoiceStatus: { botId: "b1", botName: "Brick", state } });
    const choices = () =>
        emitPrivateMessage.mock.calls.map(([message, to]) => ({ ...message.voiceModeChoice, to: to as string }));
    return {
        store,
        messages,
        sendSpoken,
        stopSpeaking,
        feeling,
        stop,
        draft,
        reply,
        status,
        choices,
        connect: () => store.send({ type: "connected", now }),
        later: (ms: number) => (now += ms),
    };
}

const bot = (fields: Record<string, unknown>) => ({ isMyMessage: false, date: new Date(1_000_000), ...fields });
const steps = (state: string, line: string, kind = "write") =>
    writable({ state, line, startedAt: 1_000_000, steps: [{ doing: line, done: line, state: "running", kind }] });

describe("what a call carries besides its sound", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("sends what the bot heard whole into its chat, once, and never words that were lost or from anyone else", async () => {
        const t = setup();
        t.draft("t1", "live", "what ti");
        t.draft("t1", "final", "what time is it");
        t.draft("t1", "final", "what time is it");
        t.draft("t2", "lost", "half of it");
        t.draft("t3", "final", "from a stranger", ME);
        await vi.advanceTimersByTimeAsync(0);
        expect(t.sendSpoken.mock.calls).toEqual([["what time is it", "t1"]]);
        t.stop();
    });

    it("offers Stop speaking only while a reply is heard, and tells the bot which one to stop", () => {
        const t = setup();
        expect(get(t.stopSpeaking)).toBeUndefined();
        t.reply({ speaking: true });
        get(t.stopSpeaking)?.();
        expect(t.choices()).toEqual([{ mode: "talk", listen: "", stopSpeaking: "r1", to: "call_abc" }]);
        expect(get(t.stopSpeaking)).toBeUndefined();
        t.reply({ speaking: true });
        t.reply({ speaking: false });
        expect(get(t.stopSpeaking)).toBeUndefined();
        t.reply({ speaking: true }, ME.spaceUserId);
        expect(get(t.stopSpeaking)).toBeUndefined();
        t.stop();
    });

    it("tells the bot to stop listening and speaking on hold, and to start again on Resume", () => {
        const t = setup();
        t.connect();
        t.store.send({ type: "meeting-joined" });
        t.store.send({ type: "resume", now: 1_000_000 });
        expect(t.choices().map((choice) => choice.mode)).toEqual(["off", "talk"]);
        t.stop();
    });

    it("says on the bar what the bot works on, so a long silent job does not end the call", async () => {
        const t = setup();
        t.connect();
        const line = steps("working", "Writing the email");
        t.messages.set([bot({ steps: line })]);
        expect(get(t.store)?.state).toMatchObject({ doing: "working", workLine: "Writing the email", work: "write" });
        t.later(11 * 60_000);
        t.store.send({ type: "tick", now: 1_000_000 + 11 * 60_000, quietMs: 5 * 60_000 });
        expect(get(t.store)?.state.phase).toBe("on");
        line.set({ ...get(line), state: "done" });
        expect(get(t.store)?.state.doing).toBe("listening");
        await vi.advanceTimersByTimeAsync(0);
        t.stop();
    });

    it("says it waits for an OK while a card raised in the call is unanswered, also after a hold", async () => {
        const t = setup();
        const ask = writable<Record<string, unknown>>({ expiresAt: 2_000_000 });
        t.messages.set([bot({ date: new Date(0), ask: writable({ expiresAt: 2_000_000 }) }), bot({ ask })]);
        t.connect();
        await vi.advanceTimersByTimeAsync(0);
        expect(get(t.store)?.state.doing).toBe("waiting");
        t.store.send({ type: "meeting-joined" });
        t.store.send({ type: "resume", now: 1_000_000 });
        await vi.advanceTimersByTimeAsync(0);
        expect(get(t.store)?.state.doing).toBe("waiting");
        ask.set({ expiresAt: 2_000_000, answer: "allow" });
        expect(get(t.store)?.state.doing).toBe("listening");
        t.stop();
    });

    it("says a yes is listened for only while a waiting card says so", async () => {
        const t = setup();
        const ask = writable<Record<string, unknown>>({ expiresAt: 2_000_000, sayYes: true, receivedAt: 1_000_000 });
        t.messages.set([bot({ ask })]);
        t.connect();
        await vi.advanceTimersByTimeAsync(0);
        expect(get(t.store)?.state).toMatchObject({ doing: "waiting", yesByVoice: true });
        // The bot server stops counting a yes: the card is for a tap
        ask.set({ expiresAt: 2_000_000, sayYes: false, receivedAt: 1_000_000 });
        expect(get(t.store)?.state.doing).toBe("waiting");
        expect(get(t.store)?.state.yesByVoice).toBeUndefined();
        ask.set({ expiresAt: 2_000_000, answer: "allow" });
        expect(get(t.store)?.state.doing).toBe("listening");
        t.stop();
    });

    it("counts a card from before the call once the bot asks it again in the call, and not before", async () => {
        const t = setup();
        const old = { expiresAt: 2_000_000, sayYes: true, receivedAt: 900_000 };
        const ask = writable<Record<string, unknown>>(old);
        t.messages.set([bot({ date: new Date(900_000), ask })]);
        t.connect();
        await vi.advanceTimersByTimeAsync(0);
        expect(get(t.store)?.state.doing).toBe("listening");
        ask.set({ ...old, receivedAt: 1_000_100 });
        expect(get(t.store)?.state).toMatchObject({ doing: "waiting", yesByVoice: true });
        t.stop();
    });

    it("says no yes is listened for on a new job while the chat still shows an older card", async () => {
        const t = setup();
        const old = { expiresAt: 2_000_000, sayYes: true, receivedAt: 900_000 };
        const ask = writable<Record<string, unknown>>(old);
        const job = { title: "Find flights", ask: true, sayYes: true, receivedAt: 1_000_000 };
        t.messages.set([bot({ date: new Date(900_000), ask }), bot({ id: "$job", newJobOffer: job })]);
        t.connect();
        await vi.advanceTimersByTimeAsync(0);
        expect(get(t.store)?.state.yesByVoice).toBeUndefined();
        ask.set({ ...old, answer: "allow" });
        expect(get(t.store)?.state.yesByVoice).toBe(true);
        t.stop();
    });

    it("says no yes is listened for on cards written before this call, which a restarted bot may have forgotten", async () => {
        const t = setup();
        const ask = writable<Record<string, unknown>>({ expiresAt: 2_000_000, sayYes: true, receivedAt: 900_000 });
        t.messages.set([bot({ ask })]);
        t.connect();
        await vi.advanceTimersByTimeAsync(0);
        expect(get(t.store)?.state.doing).toBe("waiting");
        expect(get(t.store)?.state.yesByVoice).toBeUndefined();
        const job = { title: "Find flights", ask: true, sayYes: true, receivedAt: 900_000 };
        t.messages.set([bot({ id: "$old", newJobOffer: job })]);
        expect(get(t.store)?.state.yesByVoice).toBeUndefined();
        t.stop();
    });

    it("says so for a new job asked out loud while it is the newest message, without keeping a quiet call open", async () => {
        const t = setup();
        const job = { title: "Find flights", ask: true, sayYes: true, receivedAt: 1_000_000 };
        const offer = bot({ id: "$job", newJobOffer: job });
        t.messages.set([offer]);
        t.connect();
        await vi.advanceTimersByTimeAsync(0);
        expect(get(t.store)?.state).toMatchObject({ doing: "listening", yesByVoice: true });
        t.messages.set([offer, { isMyMessage: true, date: new Date(1_000_000) }]);
        expect(get(t.store)?.state.yesByVoice).toBeUndefined();
        t.messages.set([offer]);
        expect(get(t.store)?.state.yesByVoice).toBe(true);
        closeBrickCard(newJobCardKey("$job"));
        expect(get(t.store)?.state.yesByVoice).toBeUndefined();
        t.messages.set([bot({ id: "$job2", newJobOffer: job })]);
        t.later(11 * 60_000);
        t.store.send({ type: "tick", now: 1_000_000 + 11 * 60_000, quietMs: 5 * 60_000 });
        expect(get(t.store)?.state.phase).toBe("ended");
        t.stop();
    });

    it("keeps a waiting card and a running job however many plain messages come after them", async () => {
        const t = setup();
        t.connect();
        const plain = () => bot({ steps: writable(undefined), ask: writable(undefined) });
        const card = writable<unknown>({ expiresAt: 2_000_000 });
        const line = steps("working", "Writing the email");
        const early = [bot({ steps: writable(undefined), ask: card }), bot({ steps: line, ask: writable(undefined) })];
        t.messages.set(early);
        await vi.advanceTimersByTimeAsync(0);
        t.messages.set([...early, ...Array.from({ length: 30 }, plain)]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(get(t.store)?.state).toMatchObject({ doing: "waiting", workLine: "Writing the email" });
        card.set({ expiresAt: 2_000_000, answer: { closed: true } });
        line.set({ ...get(line), state: "done" });
        expect(get(t.store)?.state).toMatchObject({ waitingNow: false, doing: "listening" });
        t.stop();
    });

    it("does not take up a line left working long before the call", async () => {
        const t = setup();
        const lost = bot({ date: new Date(100_000), steps: steps("working", "Writing the email") });
        t.messages.set([lost, ...Array.from({ length: 10 }, () => bot({ date: new Date(200_000) }))]);
        t.connect();
        await vi.advanceTimersByTimeAsync(0);
        expect(get(t.store)?.state.doing).toBe("listening");
        t.stop();
    });

    it("lets nothing of a call that was hung up write for, or end, the next one", async () => {
        const t = setup();
        let answer!: (sent: boolean) => void;
        t.sendSpoken.mockReturnValueOnce(
            new Promise<boolean>((resolve) => {
                answer = resolve;
            })
        );
        t.draft("t1", "final", "first");
        t.draft("t2", "final", "second");
        await vi.advanceTimersByTimeAsync(0);
        t.stop();
        t.store.send({ type: "end", by: "you" });
        t.store.clear();
        t.store.start("b1", "Brick");
        answer(false);
        await vi.advanceTimersByTimeAsync(0);
        expect(t.sendSpoken.mock.calls).toEqual([["first", "t1"]]);
        expect(get(t.store)?.state.phase).toBe("connecting");
    });

    it("keeps the mood of the bot's last answer for its face, and lets go of everything when the call ends", () => {
        const t = setup();
        t.reply({ isFinal: true, mood: "🙂" });
        expect(get(t.feeling)).toEqual({ mood: "🙂", moodSeq: 1 });
        t.reply({ speaking: true });
        t.stop();
        expect(get(t.feeling)).toBeUndefined();
        expect(get(t.stopSpeaking)).toBeUndefined();
        t.draft("t9", "final", "after");
        expect(t.sendSpoken).not.toHaveBeenCalled();
    });
});

describe("On a call under a person's name on the map", () => {
    it("follows that person's own flag", () => {
        const flag = writable(false);
        const users = writable(new Map([["r_1", { uuid: "sara", reactiveUser: { onACall: flag } }]]));
        const words = writable({ chat: { brickCall: { onACall: () => "On a call" } } });
        let caption: string | undefined;
        const stop = onACallCaption(users, words, "sara").subscribe((value) => (caption = value));
        expect(caption).toBeUndefined();
        flag.set(true);
        expect(caption).toBe("On a call");
        flag.set(false);
        expect(caption).toBeUndefined();
        stop();
    });
});

describe("a call that can no longer be heard or answered", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("ends as unavailable when the bot's voice stays paused: refused, out of replies or gone", () => {
        const t = setup();
        t.connect();
        t.status("paused", ME);
        t.status("connecting");
        t.status("on");
        t.status("paused");
        vi.advanceTimersByTime(4999);
        expect(get(t.store)?.state.phase).toBe("on");
        vi.advanceTimersByTime(1);
        expect(get(t.store)?.state).toMatchObject({ phase: "ended", endedBy: "unavailable" });
        t.stop();
    });

    it("goes on through a pause that passes: a reconnect or new settings", () => {
        const t = setup();
        t.connect();
        t.status("on");
        t.status("paused");
        t.status("connecting");
        t.status("on");
        vi.advanceTimersByTime(60_000);
        expect(get(t.store)?.state.phase).toBe("on");
        t.stop();
    });

    it("does not end while on hold, and ends on Resume if the voice is still gone", () => {
        const t = setup();
        t.connect();
        t.status("on");
        t.store.send({ type: "meeting-joined" });
        t.status("paused");
        vi.advanceTimersByTime(60_000);
        expect(get(t.store)?.state.phase).toBe("hold");
        t.store.send({ type: "resume", now: 1_000_000 });
        vi.advanceTimersByTime(5000);
        expect(get(t.store)?.state).toMatchObject({ phase: "ended", endedBy: "unavailable" });
        t.stop();
    });

    it("has the bot listen and speak whatever Voice choice was saved, and keeps it quiet on hold", () => {
        const t = setup();
        t.connect();
        t.status("connecting");
        t.status("on");
        t.status("connecting");
        expect(t.choices().map((choice) => choice.mode)).toEqual(["talk", "talk"]);
        t.store.send({ type: "meeting-joined" });
        t.status("on");
        t.status("connecting");
        expect(t.choices().map((choice) => choice.mode)).toEqual(["talk", "talk", "off", "off"]);
        t.stop();
    });

    it.each([
        ["no direct chat", undefined],
        ["a chat nothing can be written in", { id: "!dm", messages: writable([]) } as unknown as CallRoom],
    ])("ends as unavailable with %s, instead of hearing words it would drop", async (_name, room) => {
        const t = setup({ room });
        t.connect();
        await vi.advanceTimersByTimeAsync(0);
        expect(get(t.store)?.state).toMatchObject({ phase: "ended", endedBy: "unavailable" });
        t.draft("t1", "final", "what time is it");
        await vi.advanceTimersByTimeAsync(0);
        expect(t.sendSpoken).not.toHaveBeenCalled();
        t.stop();
    });

    it("writes nothing more and ends when the chat is no longer the two of them", async () => {
        const t = setup();
        t.connect();
        t.sendSpoken.mockResolvedValueOnce(false);
        t.draft("t1", "final", "the code is 1234");
        t.draft("t2", "final", "and more");
        await vi.advanceTimersByTimeAsync(0);
        expect(t.sendSpoken).toHaveBeenCalledTimes(1);
        expect(get(t.store)?.state).toMatchObject({ phase: "ended", endedBy: "unavailable" });
        t.stop();
    });
});

describe("telling the bot who is beside the caller", () => {
    function besideSetup(start: boolean) {
        const emitPrivateMessage = vi.fn();
        const users = writable(new Map<string, typeof BOT>([[ME.spaceUserId, ME]]));
        const beside = writable(start);
        const space = {
            observePrivateEvent: () => new Subject<unknown>(),
            observePublicEvent: () => new Subject<unknown>(),
            emitPrivateMessage,
            usersStore: users,
        } as unknown as CallChatSpace;
        const stop = carryCall({
            botId: "b1",
            space,
            room: { id: "!dm", messages: writable([]), sendSpoken: vi.fn() } as unknown as CallRoom,
            store: createCallStore(() => 0),
            stopSpeaking: writable<(() => void) | undefined>(undefined),
            feeling: writable<BotFeeling | undefined>(undefined),
            beside,
            now: () => 0,
        });
        const join = (bot = BOT) =>
            users.set(
                new Map([
                    [ME.spaceUserId, ME],
                    [bot.spaceUserId, bot],
                ])
            );
        const leave = () => users.set(new Map([[ME.spaceUserId, ME]]));
        const told = () =>
            emitPrivateMessage.mock.calls.map(([message, to]) => [
                message.$case,
                message.callerBeside.alone,
                to as string,
            ]);
        return { beside, join, leave, told, stop };
    }

    it("tells its bot as it connects, and again on every change", () => {
        const t = besideSetup(false);
        expect(t.told()).toEqual([]);
        t.join();
        expect(t.told()).toEqual([["callerBeside", true, "call_abc"]]);
        t.beside.set(true);
        t.beside.set(true);
        t.join();
        t.beside.set(false);
        expect(t.told()).toEqual([
            ["callerBeside", true, "call_abc"],
            ["callerBeside", false, "call_abc"],
            ["callerBeside", true, "call_abc"],
        ]);
        t.stop();
    });

    it("says it again to a bot that left and came back, and nothing once the call is over", () => {
        const t = besideSetup(true);
        t.join();
        t.leave();
        t.join();
        t.stop();
        t.beside.set(false);
        t.join({ ...BOT, spaceUserId: "call_new" });
        expect(t.told()).toEqual([
            ["callerBeside", false, "call_abc"],
            ["callerBeside", false, "call_abc"],
        ]);
    });
});
