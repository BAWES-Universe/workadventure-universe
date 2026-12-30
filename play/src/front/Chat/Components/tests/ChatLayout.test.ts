import { describe, expect, it } from "vitest";
import { resolveChatLayout, showNoRoomOpenPlaceholder } from "../ChatLayout";

const LIMIT = 670;

describe("resolveChatLayout", () => {
    it("shows the thread alone under 670px, hiding the list and its Chat / People tabs", () => {
        expect(resolveChatLayout(669, LIMIT, true)).toEqual({ twoColumns: false, showList: false });
    });

    it("splits list and thread at exactly 670px, with the columns and the list agreeing", () => {
        expect(resolveChatLayout(670, LIMIT, true)).toEqual({ twoColumns: true, showList: true });
    });

    it("splits list and thread above 670px", () => {
        expect(resolveChatLayout(671, LIMIT, true)).toEqual({ twoColumns: true, showList: true });
    });

    it("always shows the list when no thread is open", () => {
        expect(resolveChatLayout(250, LIMIT, false)).toEqual({ twoColumns: false, showList: true });
        expect(resolveChatLayout(669, LIMIT, false).showList).toBe(true);
    });
});

describe("showNoRoomOpenPlaceholder", () => {
    it("shows next to the list of chats on a wide panel with no conversation open", () => {
        expect(showNoRoomOpenPlaceholder(670, LIMIT, false, true)).toBe(true);
    });

    it("shows nothing beside the Bricks, Goals, Apps or Usage pages (they take the list's place)", () => {
        expect(showNoRoomOpenPlaceholder(1000, LIMIT, false, false)).toBe(false);
    });

    it("shows nothing on a narrow panel, or while a conversation is open", () => {
        expect(showNoRoomOpenPlaceholder(669, LIMIT, false, true)).toBe(false);
        expect(showNoRoomOpenPlaceholder(1000, LIMIT, true, true)).toBe(false);
    });
});
