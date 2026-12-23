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

    it("brings a warning said again back onto the card, once", () => {
        warningMessageStore.addWarningMessage("first", { stays: true });
        warningMessageStore.addWarningMessage("second", { stays: true });
        warningMessageStore.addWarningMessage("first", { stays: true });
        expect(messages()).toEqual(["second", "first"]);
    });

    it("does not put off a routine warning's end when it is said again on the card", () => {
        warningMessageStore.addWarningMessage("no access");
        vi.advanceTimersByTime(ROUTINE_WARNING_MS - 100);
        warningMessageStore.addWarningMessage("no access");
        vi.advanceTimersByTime(100);
        expect(messages()).toEqual([]);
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
});
