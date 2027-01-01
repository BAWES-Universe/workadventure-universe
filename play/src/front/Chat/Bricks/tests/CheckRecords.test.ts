import { tick } from "svelte";
import { get, writable } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../Connection/ChatConnection";

const orbit = vi.hoisted(() => ({
    onIdentityChange: vi.fn<(cb: () => void) => () => void>(),
    getCheckRecords: vi.fn<() => Promise<unknown>>(),
    tapCheckRecord: vi.fn<() => Promise<unknown>>(),
    loadedBrickChat: vi.fn<() => Promise<unknown>>(),
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: orbit }));
vi.mock("../BrickChat", () => ({ loadedBrickChat: orbit.loadedBrickChat }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { isCheckChat, readBotCheck } from "../../Bots/BotCheck";
import { checkList, pickedTime, type CheckRecord } from "../CheckRecords";
import CheckMessageItems from "../CheckMessageItems.svelte";
import CheckPanel from "../CheckPanel.svelte";

const brickId = "0b7c1d2e-1111-4222-8333-944455556666";
const itemId = "0b7c1d2e-2222-4222-8333-944455556666";
const runId = "0b7c1d2e-3333-4222-8333-944455556666";
const id = "0b7c1d2e-4444-4222-8333-944455556666";
const actionId = "0b7c1d2e-5555-4222-8333-944455556666";
const eventId = "$delivered";
const sender = `@bot_${brickId}:matrix.test`;
const field = { v: 1, itemId, runId, items: [{ name: "Postline key alert" }, { name: "Decoder invoice" }] };
const body = { msgtype: "m.text", "net.bawes.universe.alone": true, "universe.check": field };
const check = readBotCheck(sender, body, true)!;
const when = new Date();
when.setHours(10, 58, 0, 0);
const row: CheckRecord = {
    id,
    version: 3,
    toldRunId: runId,
    toldEventId: eventId,
    index: 0,
    since: when.toISOString(),
    toldAt: when.toISOString(),
    settlement: "open",
    remindAt: null,
    canUndo: false,
    lastActionId: null,
};
const second = { ...row, id: actionId, index: 1 };
const message = {
    id: eventId,
    isDeleted: writable(false),
    isModified: writable(false),
    content: writable({ body: "A check", url: undefined, urls: undefined, filename: undefined, fileNames: undefined }),
    check,
    date: new Date(),
} as unknown as ChatMessage;

describe("check message and the owner's list (#2280)", () => {
    let target: HTMLElement;
    const parts: { $destroy: () => void }[] = [];
    const messages = writable<readonly ChatMessage[]>([]);
    const text = () => target.textContent?.replace(/\s+/g, " ").trim() ?? "";
    const by = (name: string, nth = 0) => target.querySelectorAll<HTMLButtonElement>(`[data-testid="${name}"]`)[nth];
    async function settle() {
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
        await tick();
    }
    async function press(name: string, nth = 0) {
        by(name, nth).click();
        await settle();
    }
    async function mount(records: CheckRecord[] = [row]) {
        orbit.getCheckRecords.mockResolvedValue({ records });
        parts.push(new CheckMessageItems({ target, props: { check, eventId } }));
        await settle();
    }
    async function panel() {
        parts.push(new CheckPanel({ target, props: { brickId, itemId } }));
        const details = target.querySelector("details")!;
        details.open = true;
        details.dispatchEvent(new Event("toggle"));
        await settle();
    }
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.resetAllMocks();
        orbit.onIdentityChange.mockReturnValue(() => {});
        messages.set([]);
        orbit.loadedBrickChat.mockResolvedValue({ messages });
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        parts.splice(0).forEach((part) => part.$destroy());
        target.remove();
        vi.useRealTimers();
    });

    it("needs the owner and the matching Brick without another participant", () => {
        const owner = "@owner:matrix.test";
        const pair = [{ id: sender }, { id: owner }];
        expect(isCheckChat(owner, sender, pair)).toBe(true);
        expect(isCheckChat(null, sender, pair)).toBe(false);
        expect(isCheckChat(owner, owner, pair)).toBe(false);
        expect(isCheckChat(owner, sender, [{ id: owner }])).toBe(false);
        expect(isCheckChat(owner, sender, [...pair, { id: "@other:matrix.test" }])).toBe(false);
    });

    it("shows Arabic actions and requires an explicit choice before asking Orbit to change anything", async () => {
        loadLocale("ar-SA");
        setLocale("ar-SA");
        try {
            await mount();
            await press("checkMore");
            expect(text()).toContain("لهذا التحقق فقط");
            expect(text()).toContain("فهمت");
            expect(text()).toContain("تمّ");
            await press("checkRemind");
            expect(text()).toContain("التاريخ والوقت");
            expect(by("checkConfirm").disabled).toBe(true);
            expect(orbit.tapCheckRecord).not.toHaveBeenCalled();
        } finally {
            setLocale("en-US");
        }
    });

    it("only reads the Brick's original, direct, structured text and keeps a missing name in place", () => {
        expect(check).toEqual({ brickId, itemId, runId, names: ["Postline key alert", "Decoder invoice"] });
        expect(readBotCheck(sender, body, false)).toBeUndefined();
        expect(readBotCheck("@someone:matrix.test", body, true)).toBeUndefined();
        expect(readBotCheck(sender, { ...body, msgtype: "m.notice" }, true)).toBeUndefined();
        expect(readBotCheck(sender, { ...body, "net.bawes.universe.alone": false }, true)).toBeUndefined();
        const read = (over: object) => readBotCheck(sender, { ...body, "universe.check": { ...field, ...over } }, true);
        expect(read({ v: 2 })).toBeUndefined();
        expect(read({ items: Array(51).fill({ name: "alert" }) })).toBeUndefined();
        expect(read({ items: [null, { name: "  Bright\n office " }] })?.names).toEqual([null, "Bright office"]);
        for (const bad of ["owner@example.test", "https://example.test/bill", "A whole sentence.", "New invoice"]) {
            expect(read({ itemId: bad })).toBeUndefined();
            expect(read({ runId: bad })).toBeUndefined();
            expect(readBotCheck(`@bot_${bad}:matrix.test`, body, true)).toBeUndefined();
        }
    });

    it("shows only the matching event, run and position, in message order", async () => {
        await mount([{ ...row, toldRunId: id }, { ...row, toldEventId: "$other" }, { ...row, index: 2 }, second, row]);
        expect(orbit.getCheckRecords).toHaveBeenCalledWith(brickId, itemId);
        expect([...target.querySelectorAll("bdi")].map((node) => node.textContent)).toEqual(check.names);
        expect(text()).toContain("Open");
        await press("checkMore", 1);
        for (const words of [
            "For this check only",
            "Keep it open, don't tell me again unless it changes.",
            "I've handled it. Close it for this check.",
            "Remind me…",
            "You pick when.",
        ])
            expect(text()).toContain(words);
        expect(text()).not.toContain("Pause");
        expect(by("checkUndo")).toBeUndefined();
        orbit.tapCheckRecord.mockResolvedValue({
            record: { ...second, settlement: "done", lastActionId: id, canUndo: true },
        });
        await press("checkDone");
        expect(orbit.tapCheckRecord).toHaveBeenCalledWith(brickId, itemId, {
            recordId: second.id,
            version: 3,
            runId,
            action: "done",
            lastActionId: null,
        });
        expect(text()).toMatch(/Postline key alert\s*Open.*Decoder invoice\s*Done/);
    });

    it("shows Got it and allows undo only against the action that the person saw", async () => {
        await mount();
        await press("checkMore");
        orbit.tapCheckRecord.mockResolvedValueOnce({
            record: { ...row, settlement: "got_it", canUndo: true, lastActionId: actionId },
        });
        await press("checkGotIt");
        expect(orbit.tapCheckRecord).toHaveBeenCalledWith(brickId, itemId, {
            recordId: id,
            version: 3,
            runId,
            action: "got_it",
            lastActionId: null,
        });
        expect(text()).toContain("Got it");
        await press("checkMore");
        orbit.tapCheckRecord.mockResolvedValueOnce({ record: row });
        await press("checkUndo");
        expect(orbit.tapCheckRecord).toHaveBeenLastCalledWith(brickId, itemId, {
            recordId: id,
            version: 3,
            runId,
            action: "undo",
            lastActionId: actionId,
        });
        expect(text()).toContain("Open");
    });

    it("starts blank and submits only the future date and time actually picked on the local clock", async () => {
        await mount();
        await press("checkMore");
        await press("checkRemind");
        const input = target.querySelector("input")!;
        expect(input.type).toBe("datetime-local");
        expect(input.value).toBe("");
        expect(by("checkConfirm").disabled).toBe(true);
        expect(pickedTime("2000-01-01T11:30", Date.now())).toBeUndefined();
        expect(pickedTime("2099-02-30T12:00", Date.now())).toBeUndefined();
        input.value = "2099-08-23T15:27";
        input.dispatchEvent(new Event("input"));
        await tick();
        const remindAt = new Date(2099, 7, 23, 15, 27).toISOString();
        orbit.tapCheckRecord.mockResolvedValueOnce({
            record: { ...row, settlement: "remind", remindAt, canUndo: true, lastActionId: actionId },
        });
        await press("checkConfirm");
        expect(orbit.tapCheckRecord).toHaveBeenCalledWith(brickId, itemId, {
            recordId: id,
            version: 3,
            runId,
            action: "remind",
            remindAt,
            lastActionId: null,
        });
        expect(text()).toContain("Remind me ·");
    });

    it("reads the label only from the matching delivered chat and otherwise shows a time", async () => {
        messages.set([message]);
        orbit.getCheckRecords.mockResolvedValue({ records: [{ ...row, settlement: "got_it" }] });
        await panel();
        await vi.waitFor(() => expect(text()).toContain("Postline key alert"));
        expect(text()).toContain("What this check keeps");
        expect(text()).toContain("Got it · since 10:58 AM");
        expect(text()).toContain(
            "This check keeps a short list of which emails it already told you about (by a reference, not the text) and what you said about them. It's deleted when you delete the check or disconnect the App."
        );
        for (const other of [
            { id: "$other" },
            { check: { ...check, brickId: id } },
            { check: { ...check, itemId: id } },
            { check: { ...check, runId: id } },
            { isDeleted: writable(true) },
            { isModified: writable(true) },
            { content: writable({ ...get(message.content), forwarded: { note: "Forwarded", words: "A check" } }) },
        ]) {
            messages.set([{ ...message, ...other }]);
            // eslint-disable-next-line no-await-in-loop
            await tick();
            expect(text()).toContain("Item from 10:58 AM");
            expect(text()).not.toContain(check.names[0]);
        }
    });

    it("updates after the person's words, then drops forgotten records", async () => {
        messages.set([message]);
        await mount();
        await vi.waitFor(() => expect(orbit.loadedBrickChat).toHaveBeenCalledWith(brickId));
        orbit.getCheckRecords.mockResolvedValue({ records: [{ ...row, settlement: "done" }] });
        messages.set([message, { ...message, id: "$answered", check: undefined }]);
        await settle();
        expect(text()).toContain("Done");
        orbit.getCheckRecords.mockResolvedValue({ records: [] });
        window.dispatchEvent(new Event("focus"));
        await settle();
        expect(text()).toBe("");
    });

    it("does not retry a stale tap, apply another version's acknowledgment or expose a rejected owner's list", async () => {
        await mount();
        await press("checkMore");
        orbit.getCheckRecords.mockRejectedValue(new Error("no access"));
        orbit.tapCheckRecord.mockResolvedValueOnce({ record: { ...row, version: 4, settlement: "done" } });
        await press("checkDone");
        expect(orbit.tapCheckRecord).toHaveBeenCalledTimes(1);
        expect(orbit.getCheckRecords).toHaveBeenCalledTimes(2);
        expect(text()).toBe("");
    });

    it("cannot act on a stale version, undo nothing or submit a reminder without a time", async () => {
        await mount();
        const list = checkList(brickId, itemId);
        expect(await list.tap({ ...row, version: 2 }, "done")).toBe(false);
        expect(await list.tap(row, "undo")).toBe(false);
        expect(await list.tap(row, "remind")).toBe(false);
        expect(orbit.tapCheckRecord).not.toHaveBeenCalled();
    });

    it("does not apply a second tap while Done is being saved", async () => {
        await mount();
        await press("checkMore");
        let finish!: (reply: unknown) => void;
        orbit.tapCheckRecord.mockReturnValueOnce(
            new Promise((resolve) => {
                finish = resolve;
            })
        );
        const button = by("checkDone");
        button.click();
        button.click();
        expect(orbit.tapCheckRecord).toHaveBeenCalledTimes(1);
        finish({ record: { ...row, settlement: "done" } });
        await settle();
        expect(text()).toContain("Done");
    });

    it("refreshes when live chat arrived before Orbit received its delivery mark", async () => {
        await mount([]);
        await vi.waitFor(() => expect(orbit.loadedBrickChat).toHaveBeenCalled());
        vi.useFakeTimers();
        messages.set([message]);
        await vi.advanceTimersByTimeAsync(0);
        orbit.getCheckRecords.mockResolvedValue({ records: [row] });
        await vi.advanceTimersByTimeAsync(1000);
        expect(text()).toContain("Postline key alert");
        expect(orbit.tapCheckRecord).not.toHaveBeenCalled();
    });

    it("keeps reading for a late delivery mark, shows it is waiting, then offers to try again", async () => {
        await mount([]);
        await vi.waitFor(() => expect(orbit.loadedBrickChat).toHaveBeenCalled());
        vi.useFakeTimers();
        messages.set([message]);
        await vi.advanceTimersByTimeAsync(0);
        expect(by("checkPendingMore").disabled).toBe(true);
        orbit.getCheckRecords.mockResolvedValue({ records: [] });
        await vi.advanceTimersByTimeAsync(31_000);
        expect(by("checkRetry")).toBeDefined();
        const calls = orbit.getCheckRecords.mock.calls.length;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(orbit.getCheckRecords).toHaveBeenCalledTimes(calls);
        orbit.getCheckRecords.mockResolvedValue({ records: [row] });
        by("checkRetry").click();
        await vi.advanceTimersByTimeAsync(0);
        expect(by("checkMore").disabled).toBe(false);
        expect(orbit.tapCheckRecord).not.toHaveBeenCalled();
    });

    it("shows the buttons when the receipt is saved after the first retry, with no new message or focus", async () => {
        await mount([]);
        await vi.waitFor(() => expect(orbit.loadedBrickChat).toHaveBeenCalled());
        vi.useFakeTimers();
        messages.set([message]);
        await vi.advanceTimersByTimeAsync(1500);
        expect(by("checkMore")).toBeUndefined();
        orbit.getCheckRecords.mockResolvedValue({ records: [row] });
        await vi.advanceTimersByTimeAsync(1500);
        expect(by("checkMore").disabled).toBe(false);
        expect(orbit.tapCheckRecord).not.toHaveBeenCalled();
    });

    it("does not wait for the items of an old message, which were forgotten", async () => {
        messages.set([{ ...message, date: new Date(Date.now() - 86_400_000) }]);
        await mount([]);
        await vi.waitFor(() => expect(orbit.loadedBrickChat).toHaveBeenCalled());
        await settle();
        expect(text()).toBe("");
    });

    it.each([true, false])("waits for each of two new deliveries on its own (older saved: %s)", async (saved) => {
        messages.set([{ ...message, id: "$older" }, message]);
        const older = document.body.appendChild(document.createElement("div"));
        orbit.getCheckRecords.mockResolvedValue({ records: [row] });
        vi.useFakeTimers();
        parts.push(new CheckMessageItems({ target, props: { check, eventId } }));
        parts.push(new CheckMessageItems({ target: older, props: { check, eventId: "$older" } }));
        await vi.advanceTimersByTimeAsync(0);
        const has = (where: HTMLElement, name: string) => !!where.querySelector(`[data-testid="${name}"]`);
        expect(has(older, "checkPending")).toBe(true);
        if (saved) {
            orbit.getCheckRecords.mockResolvedValue({
                records: [row, { ...row, id: actionId, toldEventId: "$older" }],
            });
        }
        await vi.advanceTimersByTimeAsync(31_000);
        expect(has(older, "checkItems")).toBe(saved);
        expect(has(older, "checkRetry")).toBe(!saved);
        expect(has(target, "checkItems")).toBe(true);
        expect(has(target, "checkRetry")).toBe(false);
        expect(orbit.tapCheckRecord).not.toHaveBeenCalled();
        older.remove();
    });

    it("reads again what a tap made it drop", async () => {
        await mount();
        await press("checkMore");
        orbit.getCheckRecords.mockReturnValueOnce(new Promise(() => {}));
        checkList(brickId, itemId).reload();
        const calls = orbit.getCheckRecords.mock.calls.length;
        orbit.tapCheckRecord.mockResolvedValueOnce({ record: { ...row, settlement: "done" } });
        await press("checkDone");
        expect(orbit.getCheckRecords).toHaveBeenCalledTimes(calls + 1);
    });

    it("does not let an old read return after a change of account", async () => {
        let finish!: (reply: unknown) => void;
        orbit.getCheckRecords.mockReturnValueOnce(
            new Promise((resolve) => {
                finish = resolve;
            })
        );
        const list = checkList(brickId, itemId);
        const stop = list.subscribe(() => {});
        orbit.onIdentityChange.mock.calls[0][0]();
        finish({ records: [row] });
        await settle();
        expect(get(list).records).toEqual([]);
        expect(await list.tap(row, "done")).toBe(false);
        expect(orbit.tapCheckRecord).not.toHaveBeenCalled();
        stop();
    });
});
