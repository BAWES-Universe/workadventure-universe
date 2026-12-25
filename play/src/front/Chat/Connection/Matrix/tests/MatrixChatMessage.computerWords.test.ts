import { get } from "svelte/store";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { MatrixEvent, Room } from "matrix-js-sdk";

vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn(),
}));
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: (member: { userId: string } | null) => (member ? { chatId: member.userId } : undefined),
}));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import { MatrixChatMessage } from "../MatrixChatMessage";

const ME = "@me:matrix.test";
const BRICK = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test";

function textEvent(sender: string, content: Record<string, unknown>): MatrixEvent {
    return {
        getId: () => "$answer",
        getDate: () => new Date(161_000),
        localTimestamp: 101_000,
        getSender: () => sender,
        getOriginalContent: () => content,
        getUnsigned: () => ({}),
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        replacingEventId: () => undefined,
        replyEventId: undefined,
        on: () => {},
    } as unknown as MatrixEvent;
}

function fakeRoom(): Room {
    return {
        client: {
            getUserId: () => ME,
            getSafeUserId: () => ME,
            getUser: () => null,
        },
        getMember: (userId: string) => ({ userId, powerLevelNorm: 0 }),
        getLiveTimeline: () => ({
            getState: () => ({ hasSufficientPowerLevelFor: () => false }),
        }),
        getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
    } as unknown as Room;
}

const message = (sender: string, content: Record<string, unknown>) =>
    new MatrixChatMessage(textEvent(sender, content), fakeRoom(), sender === ME, true);

const said = (field: unknown, body: string, sender = BRICK) =>
    get(message(sender, { msgtype: "m.text", body, "universe.computer": field }).content).body;

describe("a fixed sentence about a Brick's computer", () => {
    beforeAll(() => {
        loadLocale("en-US");
        loadLocale("ar-SA");
    });

    it("reads in the person's own language, with the job's name", () => {
        setLocale("ar-SA");
        const paused = said({ words: "pausedMonth", name: "Stall fees" }, "This month's computer time is used up.");
        expect(paused).toContain("«Stall fees»");
        expect(paused).toContain("نفد وقت الحاسوب");
        expect(said({ words: "monthLow" }, "One thing to know.")).toContain("](#usage)");
        setLocale("en-US");
        expect(said({ words: "carriedOn", name: "Stall fees" }, "x")).toBe("I'm carrying on with “Stall fees”.");
    });

    it("words only the end of an answer that lost a sentence", () => {
        setLocale("ar-SA");
        expect(said({ words: "notMeasured" }, "About 89 BPM. (I left out what I had not measured.)")).toBe(
            "About 89 BPM. (حذفت ما لم أقسه.)"
        );
        expect(said({ words: "notMeasured" }, "About 89 BPM.")).toBe("About 89 BPM.");
    });

    it("keeps its own words for anything unknown, and for a person's message", () => {
        setLocale("ar-SA");
        expect(said({ words: "paid" }, "Hello")).toBe("Hello");
        expect(said({ words: "carriedOn", name: "x" }, "Hello", ME)).toBe("Hello");
    });
});
