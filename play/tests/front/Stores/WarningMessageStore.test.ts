import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROUTINE_WARNING_MS, warningMessageStore } from "../../../src/front/Stores/ErrorStore";

const messages = () => get(warningMessageStore).map((warning) => warning.message);

describe("the warnings waiting on the card", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
        for (const warning of get(warningMessageStore)) warningMessageStore.close(warning.id);
        vi.useRealTimers();
    });

    it("clears a routine one by itself", () => {
        warningMessageStore.addWarningMessage("no access");
        vi.advanceTimersByTime(ROUTINE_WARNING_MS - 1);
        expect(messages()).toEqual(["no access"]);
        vi.advanceTimersByTime(1);
        expect(messages()).toEqual([]);
    });

    it("keeps one that needs the person until it is closed", () => {
        warningMessageStore.addWarningMessage("camera off", { stays: true });
        vi.advanceTimersByTime(ROUTINE_WARNING_MS * 10);
        expect(messages()).toEqual(["camera off"]);
        warningMessageStore.close(get(warningMessageStore)[0].id);
        expect(messages()).toEqual([]);
    });

    it("does not clear one while another covers it: its while starts when it is back on the card", () => {
        warningMessageStore.addWarningMessage("first");
        vi.advanceTimersByTime(ROUTINE_WARNING_MS - 100);
        warningMessageStore.addWarningMessage("second");
        vi.advanceTimersByTime(ROUTINE_WARNING_MS);
        expect(messages()).toEqual(["first"]);
        vi.advanceTimersByTime(ROUTINE_WARNING_MS - 1);
        expect(messages()).toEqual(["first"]);
        vi.advanceTimersByTime(1);
        expect(messages()).toEqual([]);
    });

    it("shows a routine one over one that stays, then goes back to it", () => {
        warningMessageStore.addWarningMessage("camera off", { stays: true });
        warningMessageStore.addWarningMessage("no access");
        vi.advanceTimersByTime(ROUTINE_WARNING_MS);
        expect(messages()).toEqual(["camera off"]);
    });

    it("says what is true now when its own id is used again: a call that was slow, then failed, then works", () => {
        warningMessageStore.addWarningMessage("call trouble", { id: "relay", icon: "call" });
        warningMessageStore.addWarningMessage("call trouble", { id: "relay", title: "Calls may fail", stays: true });
        expect(get(warningMessageStore)).toHaveLength(1);
        expect(get(warningMessageStore)[0].title).toBe("Calls may fail");
        vi.advanceTimersByTime(ROUTINE_WARNING_MS * 3);
        expect(messages()).toEqual(["call trouble"]);

        // Only slow again: no title, and it clears by itself as a routine one does
        warningMessageStore.addWarningMessage("call trouble", { id: "relay", icon: "call" });
        expect(get(warningMessageStore)).toHaveLength(1);
        expect(get(warningMessageStore)[0].title).toBeUndefined();
        vi.advanceTimersByTime(ROUTINE_WARNING_MS);
        expect(messages()).toEqual([]);

        warningMessageStore.addWarningMessage("call trouble", { id: "relay", title: "Calls may fail", stays: true });
        warningMessageStore.close("relay");
        expect(messages()).toEqual([]);
    });

    it("brings a warning said again back onto the card, once", () => {
        warningMessageStore.addWarningMessage("first", { stays: true });
        warningMessageStore.addWarningMessage("second", { stays: true });
        warningMessageStore.addWarningMessage("first", { stays: true });
        expect(messages()).toEqual(["second", "first"]);
    });

    it("gives a routine warning its whole while again when it is said again on the card", () => {
        warningMessageStore.addWarningMessage("no access");
        vi.advanceTimersByTime(ROUTINE_WARNING_MS - 100);
        warningMessageStore.addWarningMessage("no access");
        vi.advanceTimersByTime(ROUTINE_WARNING_MS - 1);
        expect(messages()).toEqual(["no access"]);
        vi.advanceTimersByTime(1);
        expect(messages()).toEqual([]);
    });

    it("puts one that stays under a routine one already there, which does not show late", () => {
        warningMessageStore.addWarningMessage("chats still loading");
        warningMessageStore.addWarningMessage("camera off", { stays: true });
        expect(messages()).toEqual(["camera off", "chats still loading"]);
        vi.advanceTimersByTime(ROUTINE_WARNING_MS);
        expect(messages()).toEqual(["camera off"]);
    });

    it("waits while another card lies over the warning card, then starts its while again", () => {
        warningMessageStore.addWarningMessage("no access");
        vi.advanceTimersByTime(ROUTINE_WARNING_MS - 100);
        warningMessageStore.hold(true);
        vi.advanceTimersByTime(ROUTINE_WARNING_MS * 3);
        expect(messages()).toEqual(["no access"]);
        warningMessageStore.hold(false);
        vi.advanceTimersByTime(ROUTINE_WARNING_MS - 1);
        expect(messages()).toEqual(["no access"]);
        vi.advanceTimersByTime(1);
        expect(messages()).toEqual([]);
    });

    it("keeps a routine warning that is said again as one that stays", () => {
        warningMessageStore.addWarningMessage("no access");
        warningMessageStore.addWarningMessage("no access", { stays: true });
        vi.advanceTimersByTime(ROUTINE_WARNING_MS * 3);
        expect(messages()).toEqual(["no access"]);
    });

    it("keeps two that share a line under different titles", () => {
        warningMessageStore.addWarningMessage("Ask it again.", { title: "Linear is connected" });
        warningMessageStore.addWarningMessage("Ask it again.", { title: "Gmail is connected" });
        expect(get(warningMessageStore).map((warning) => warning.title)).toEqual([
            "Linear is connected",
            "Gmail is connected",
        ]);
    });
});
