import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    BOT_MOODS,
    botFeeling,
    cutBotSpeech,
    finishBotReply,
    forgetBotFeelings,
    MOOD_NAME,
    noteBotError,
    noteBotSteps,
    setBotMood,
    setBotWork,
    setBotWriting,
    WAVE_MOOD,
} from "../BotMood";
import { parseBotSteps, workKindOf } from "../BotSteps";

const field = (state: string, steps: object[]) => ({ v: 1, state, line: "x", startedAt: 1, steps });
const step = (kind: string | undefined, state: string) => ({ doing: "Doing", done: "Done", state, kind });

describe("how a bot feels beside its Woka (#1667)", () => {
    it("keeps the mood a reply came with, and clears it when the next reply has none", () => {
        const feeling = botFeeling("bot-a");
        expect(get(feeling)).toBeUndefined();
        setBotMood("bot-a", "😄");
        expect(get(feeling)?.mood).toBe("😄");
        const first = get(feeling)!.moodSeq;
        setBotMood("bot-a", "😄");
        expect(get(feeling)!.moodSeq).toBeGreaterThan(first);
        setBotMood("bot-a", undefined);
        expect(get(feeling)).toBeUndefined();
    });

    it("draws only the moods it knows", () => {
        setBotMood("bot-b", "💣");
        expect(get(botFeeling("bot-b"))).toBeUndefined();
    });

    it("draws the wave a bot gives a person who said they are done (#1670)", () => {
        setBotMood("bot-w", WAVE_MOOD);
        expect(get(botFeeling("bot-w"))?.mood).toBe("👋");
        setBotMood("bot-w", undefined);
    });

    it("keeps work and mood apart, each bot on its own", () => {
        setBotWork("bot-c", "search");
        setBotMood("bot-c", "🙂");
        expect(get(botFeeling("bot-c"))).toMatchObject({ mood: "🙂", work: "search" });
        setBotWork("bot-c", undefined);
        expect(get(botFeeling("bot-c"))?.work).toBeUndefined();
        expect(get(botFeeling("bot-d"))).toBeUndefined();
        setBotMood("bot-c", undefined);
    });
});

describe("a bot writing a reply", () => {
    it("shows the pen, unless a running step already names the work", () => {
        const feeling = botFeeling("bot-g");
        setBotWriting("bot-g", true);
        expect(get(feeling)?.work).toBe("write");
        setBotWork("bot-g", "search");
        expect(get(feeling)?.work).toBe("search");
        setBotWork("bot-g", undefined);
        expect(get(feeling)?.work).toBe("write");
        setBotWriting("bot-g", false);
        expect(get(feeling)).toBeUndefined();
    });

    it("leaves no trace for a bot that never wrote, and goes with forgetBotFeelings", () => {
        setBotWriting("bot-h", false);
        expect(get(botFeeling("bot-h"))).toBeUndefined();
        setBotWriting("bot-h", true);
        forgetBotFeelings("bot-h");
        expect(get(botFeeling("bot-h"))).toBeUndefined();
    });
});

describe("forgetBotFeelings", () => {
    it("lets one bot's emoji go when it leaves, or every bot's when the chat closes", () => {
        setBotWork("bot-e", "read");
        setBotMood("bot-f", "😄");
        forgetBotFeelings("bot-e");
        expect(get(botFeeling("bot-e"))).toBeUndefined();
        expect(get(botFeeling("bot-f"))?.mood).toBe("😄");
        forgetBotFeelings();
        expect(get(botFeeling("bot-f"))).toBeUndefined();
    });
});

describe("workKindOf", () => {
    it("is what the newest running step is about", () => {
        const steps = parseBotSteps(field("working", [step("read", "done"), step("search", "running")]))!;
        expect(workKindOf(steps)).toBe("search");
    });

    it("is writing once every step has finished and the answer is being written", () => {
        expect(workKindOf(parseBotSteps(field("working", [step("read", "done")]))!)).toBe("write");
    });

    it("is writing for a step the bot server gave no kind", () => {
        expect(workKindOf(parseBotSteps(field("working", [step(undefined, "running")]))!)).toBe("write");
    });

    it("is nothing once the line is done or stopped", () => {
        expect(workKindOf(parseBotSteps(field("done", [step("read", "done")]))!)).toBeUndefined();
        expect(workKindOf(parseBotSteps(field("stopped", [step("read", "failed")]))!)).toBeUndefined();
    });
});

describe("what each mood is called (#1667)", () => {
    it("names every mood a bot can show, each differently, so the label always matches the emoji", () => {
        const names = BOT_MOODS.map((mood) => MOOD_NAME[mood]);
        expect(names.every(Boolean)).toBe(true);
        expect(new Set(names).size).toBe(BOT_MOODS.length);
    });
});

describe("what a Brick's tile plays for a reply (Living Bricks)", () => {
    const line = (state: string, ...states: string[]) =>
        parseBotSteps({
            v: 1,
            state,
            line: "x",
            startedAt: 1,
            steps: states.map((stepState) => ({ doing: "Doing", done: "Done", state: stepState, kind: "search" })),
        })!;
    const cue = (id: string) => get(botFeeling(id))?.cue;
    const seqOf = (id: string) => get(botFeeling(id))?.cueSeq ?? 0;

    beforeEach(() => {
        forgetBotFeelings();
    });

    it("plays a hop for a joke on a reply with no steps, once for each reply", () => {
        finishBotReply("bot-j", "😏");
        const first = seqOf("bot-j");
        expect(cue("bot-j")).toBe("hop");
        finishBotReply("bot-j", "😏");
        expect(seqOf("bot-j")).toBeGreaterThan(first);
    });

    it("plays confetti when the person is very happy and every step worked, but not twice in a row", () => {
        noteBotSteps("bot-c", "steps-1", line("done", "done", "done"));
        finishBotReply("bot-c", "😄");
        expect(cue("bot-c")).toBe("confetti");
        noteBotSteps("bot-c", "steps-2", line("done", "done"));
        finishBotReply("bot-c", "😄");
        expect(cue("bot-c")).toBe("hop");
        noteBotSteps("bot-c", "steps-3", line("done", "done"));
        finishBotReply("bot-c", "😄");
        // The hop between them ended the run
        expect(cue("bot-c")).toBe("confetti");
    });

    it("waits for the steps line to end when the answer comes first, as it does on a live reply", () => {
        noteBotSteps("bot-w", "steps-1", line("working", "done"));
        finishBotReply("bot-w", "😄");
        const before = seqOf("bot-w");
        expect(cue("bot-w")).toBeUndefined();
        noteBotSteps("bot-w", "steps-1", line("done", "done"));
        expect(seqOf("bot-w")).toBeGreaterThan(before);
        expect(cue("bot-w")).toBe("confetti");
    });

    it("stays calm when the steps line never ends", () => {
        vi.useFakeTimers();
        try {
            noteBotSteps("bot-n", "steps-1", line("working", "done"));
            finishBotReply("bot-n", "😄");
            expect(cue("bot-n")).toBeUndefined();
            vi.advanceTimersByTime(5000);
            expect(cue("bot-n")).toBe("up");
        } finally {
            vi.useRealTimers();
        }
    });

    it("looks concerned, and nothing playful follows, when a step failed", () => {
        noteBotSteps("bot-f", "steps-1", line("done", "done", "failed"));
        const concern = get(botFeeling("bot-f"))?.cueSeq;
        expect(cue("bot-f")).toBe("concern");
        finishBotReply("bot-f", "😄");
        expect(cue("bot-f")).toBe("concern");
        expect(get(botFeeling("bot-f"))?.cueSeq).toBe(concern);
    });

    it("looks concerned at once when the reply stops part-way, since no answer may follow", () => {
        noteBotSteps("bot-s", "steps-1", line("stopped", "done"));
        expect(cue("bot-s")).toBe("concern");
    });

    it("looks concerned when the answer comes after a failed step, whatever the mood", () => {
        noteBotSteps("bot-g", "steps-1", line("working", "failed"));
        finishBotReply("bot-g", "😄");
        noteBotSteps("bot-g", "steps-1", line("done", "failed"));
        expect(cue("bot-g")).toBe("concern");
    });

    it("looks concerned when the reply ends in an error", () => {
        noteBotError("bot-e");
        expect(cue("bot-e")).toBe("concern");
    });

    it("holds the waiting look while a card waits for the OK, and lets go when the line moves on", () => {
        noteBotSteps("bot-k", "steps-1", line("working", "done", "waiting"));
        expect(get(botFeeling("bot-k"))?.waiting).toBe(true);
        noteBotSteps("bot-k", "steps-1", line("working", "done", "running"));
        expect(get(botFeeling("bot-k"))?.waiting).toBe(false);
        expect(get(botFeeling("bot-k"))?.work).toBe("search");
    });

    it("ends the waiting look when a plain answer comes after the OK, whichever came first on the waiting reply", () => {
        // The answer asking for the OK came first, the steps line ended waiting just after
        noteBotSteps("bot-ok", "steps-1", line("working", "waiting"));
        finishBotReply("bot-ok", undefined);
        noteBotSteps("bot-ok", "steps-1", line("done", "waiting"));
        expect(get(botFeeling("bot-ok"))?.waiting).toBe(true);
        // The person answered the card; the bot's next reply is a plain answer with no steps line
        finishBotReply("bot-ok", "🙂");
        expect(get(botFeeling("bot-ok"))?.waiting).toBeFalsy();
    });

    it("keeps the waiting look when the answer that asks for the OK comes after its steps line ended", () => {
        noteBotSteps("bot-ask", "steps-1", line("done", "waiting"));
        finishBotReply("bot-ask", undefined);
        expect(get(botFeeling("bot-ask"))?.waiting).toBe(true);
    });

    it("does not let one reply's steps colour the next reply, which has none", () => {
        noteBotSteps("bot-m", "steps-1", line("done", "done"));
        finishBotReply("bot-m", "😄");
        expect(cue("bot-m")).toBe("confetti");
        // The next reply has no steps line: it is a plain reply, not another celebration
        finishBotReply("bot-m", "😄");
        expect(cue("bot-m")).toBe("hop");
    });

    it("does not carry a reply's steps over after a long time", () => {
        const now = 1_000_000;
        noteBotSteps("bot-t", "steps-1", line("done", "done"), now);
        finishBotReply("bot-t", "😄", now + 60_000);
        expect(cue("bot-t")).toBe("hop");
    });

    it("tells the tile when someone spoke over the voice", () => {
        const before = get(botFeeling("bot-q"))?.quietSeq ?? 0;
        cutBotSpeech("bot-q");
        expect(get(botFeeling("bot-q"))?.quietSeq).toBeGreaterThan(before);
    });

    it("forgets everything about a bot that left", () => {
        noteBotSteps("bot-x", "steps-1", line("working", "done"));
        finishBotReply("bot-x", "😄");
        forgetBotFeelings("bot-x");
        expect(get(botFeeling("bot-x"))).toBeUndefined();
        // Its half-matched reply is gone too: a new plain reply is a plain reply
        finishBotReply("bot-x", "😄");
        expect(cue("bot-x")).toBe("hop");
    });
});
