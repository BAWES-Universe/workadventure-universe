import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A note a Brick sent to the Universe team (mock "Brick reports inbox", screens 6 and 7): read from the answer's message, the line under
 * the answer, what was sent, the person's own words sent only when they press Send, what became of it read from Orbit, and Take it back
 * for 24 hours.
 */
const game = vi.hoisted(() => ({
    takeBack: vi.fn<(id: string, key: string) => Promise<"taken" | "too_late" | "failed">>(),
    addWords: vi.fn<(id: string, key: string, words: string) => Promise<{ outcome: string; words?: string }>>(),
    status: vi.fn<(id: string, key: string) => Promise<{ state: string; words: string; receipt?: object } | null>>(),
    openModal: vi.fn<(component: unknown, props: unknown) => void>(),
    closeModal: vi.fn<() => void>(),
}));
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("svelte-modals", () => ({ closeModal: game.closeModal, openModal: game.openModal }));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: {
        takeBackBrickReport: game.takeBack,
        addBrickReportWords: game.addWords,
        brickReportStatus: game.status,
    },
}));

import { get, writable } from "svelte/store";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import {
    BRICK_REPORTS_KEY,
    BRICK_REPORT_UNCONFIRMED_KEY,
    TAKE_BACK_MS,
    canTakeBack,
    readBrickReports,
    readReportUnconfirmed,
    type BrickReport,
} from "../BrickReport";
import { privateReceipts, readReportStatus, sentReportWords, takenBackReports } from "../BrickReportStore";
import BrickReportLine from "../BrickReportLine.svelte";
import BrickReportSheet from "../BrickReportSheet.svelte";

const BRICK_SENDER = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test";
const NOW = Date.parse("2026-11-26T10:00:00.000Z");

const field = (over: Record<string, unknown> = {}) => ({
    id: "note-1",
    key: "key-1234567890abcdef",
    kind: "problem",
    area: "pages",
    title: "Failed: read_page",
    retried: true,
    wordsDraft: "Links on my listings page do nothing when tapped.",
    sentAt: NOW,
    ...over,
});

describe("reading the notes on a Brick's answer", () => {
    it("reads each whole note, once, from a Brick's own text message", () => {
        const content = {
            msgtype: "m.text",
            body: "Sent.",
            [BRICK_REPORTS_KEY]: [field(), field(), field({ id: "note-2", kind: "odd", area: "odd", sentAt: "x" })],
        };
        expect(readBrickReports(BRICK_SENDER, content)).toEqual([
            field(),
            { ...field({ id: "note-2" }), kind: "problem", area: "other", sentAt: 0 },
        ]);
        // A note with nothing more: not tried again, no words
        expect(
            readBrickReports(BRICK_SENDER, {
                msgtype: "m.text",
                body: "x",
                [BRICK_REPORTS_KEY]: [field({ retried: "yes", wordsDraft: 4 })],
            })
        ).toEqual([{ ...field(), retried: false, wordsDraft: "" }]);
    });

    it("reads nothing from a person's message, another type, or a note with no id, key or title", () => {
        const content = { msgtype: "m.text", body: "x", [BRICK_REPORTS_KEY]: [field()] };
        expect(readBrickReports("@alice:matrix.test", content)).toEqual([]);
        expect(readBrickReports(BRICK_SENDER, { ...content, msgtype: "m.notice" })).toEqual([]);
        expect(
            readBrickReports(BRICK_SENDER, {
                msgtype: "m.text",
                body: "x",
                [BRICK_REPORTS_KEY]: [field({ id: "" }), field({ key: 3 }), field({ title: " " })],
            })
        ).toEqual([]);
        expect(readBrickReports(BRICK_SENDER, { msgtype: "m.text", body: "x", [BRICK_REPORTS_KEY]: "no" })).toEqual([]);
    });

    it("reads that a note could not be confirmed only on a Brick's own answer", () => {
        const content = { msgtype: "m.text", body: "x", [BRICK_REPORT_UNCONFIRMED_KEY]: true };
        expect(readReportUnconfirmed(BRICK_SENDER, content)).toBe(true);
        expect(readReportUnconfirmed("@alice:matrix.test", content)).toBe(false);
        expect(readReportUnconfirmed(BRICK_SENDER, { msgtype: "m.text", body: "x" })).toBe(false);
    });

    it("can be taken back for 24 hours, by the message's time when the note does not say", () => {
        const report = readBrickReports(BRICK_SENDER, {
            msgtype: "m.text",
            body: "x",
            [BRICK_REPORTS_KEY]: [field()],
        })[0];
        expect(canTakeBack(report, null, NOW + TAKE_BACK_MS - 1)).toBe(true);
        expect(canTakeBack(report, null, NOW + TAKE_BACK_MS)).toBe(false);
        expect(canTakeBack({ ...report, sentAt: 0 }, NOW, NOW + 1000)).toBe(true);
        expect(canTakeBack({ ...report, sentAt: 0 }, null, NOW)).toBe(false);
    });
});

async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
        // eslint-disable-next-line no-await-in-loop
        await tick();
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
    }
}

describe("the line under the answer and what was sent", () => {
    let target: HTMLElement;
    let part: { $destroy: () => void } | undefined;
    const report = field() as BrickReport;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        game.status.mockResolvedValue({ state: "live", words: "" });
        sentReportWords.set(new Map());
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(NOW + 60_000);
        takenBackReports.set(new Set());
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        part?.$destroy();
        part = undefined;
        target.remove();
        vi.useRealTimers();
    });

    const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const text = () => target.textContent?.replace(/\s+/g, " ").trim() ?? "";

    it("says it was sent with the note's number, and See what was sent opens the note", async () => {
        part = new BrickReportLine({ target, props: { reports: [report], messageAt: NOW } });
        await settle();
        // The number on Orbit's receipt: the first 8 hex of the SHA-256 of the note's id
        expect(byId("brickReportLine")?.textContent?.replace(/\s+/g, " ").trim()).toBe(
            "Sent to the Universe team · RC-EA503D89"
        );
        expect(byId("brickReportNumber")?.getAttribute("dir")).toBe("ltr");
        expect(byId("brickReportSee")?.textContent).toBe("See what was sent");
        byId("brickReportSee")?.click();
        expect(game.openModal).toHaveBeenCalledWith(BrickReportSheet, { report, messageAt: NOW });
    });

    it("shows Taken back from another device without opening the note, asking Orbit once", async () => {
        const fresh = { ...report, id: "note-other-device" };
        game.status.mockResolvedValue({ state: "taken_back", words: "" });
        part = new BrickReportLine({ target, props: { reports: [fresh], messageAt: NOW } });
        await settle();
        expect(game.status).toHaveBeenCalledWith("note-other-device", "key-1234567890abcdef", "en-US");
        expect(byId("brickReportTakenBack")?.textContent).toBe("Taken back");
        part.$destroy();
        part = new BrickReportLine({ target, props: { reports: [fresh], messageAt: NOW } });
        await settle();
        expect(game.status).toHaveBeenCalledTimes(1);
    });

    it("takes the number away with the note: Taken back and nothing else", async () => {
        takenBackReports.set(new Set(["note-1"]));
        part = new BrickReportLine({ target, props: { reports: [report], messageAt: NOW } });
        await settle();
        expect(text()).toBe("Taken back");
        expect(byId("brickReportSee")).toBeNull();
    });

    it("says a note it could not confirm, with no number, and never that it was sent", async () => {
        part = new BrickReportLine({ target, props: { reports: [], messageAt: NOW, unconfirmed: true } });
        await settle();
        expect(text()).toBe("I couldn't confirm the report went through");
        expect(byId("brickReportNumber")).toBeNull();
        expect(byId("brickReportLine")).toBeNull();
        expect(game.status).not.toHaveBeenCalled();
    });

    it("drops the warning while the message is deleted, and shows it again if deleting fails", async () => {
        const deleted = writable(false);
        part = new BrickReportLine({
            target,
            props: { reports: [], messageAt: NOW, unconfirmed: true, deleted },
        });
        await settle();
        deleted.set(true);
        await settle();
        expect(text()).toBe("");
        deleted.set(false);
        await settle();
        expect(text()).toBe("I couldn't confirm the report went through");
    });

    it("asks Orbit again the next time the line is drawn when it could not answer", async () => {
        const lost = { ...report, id: "note-lost-read" };
        game.status.mockResolvedValueOnce(null);
        part = new BrickReportLine({ target, props: { reports: [lost], messageAt: NOW } });
        await settle();
        part.$destroy();
        game.status.mockResolvedValueOnce({ state: "taken_back", words: "" });
        part = new BrickReportLine({ target, props: { reports: [lost], messageAt: NOW } });
        await settle();
        expect(game.status).toHaveBeenCalledTimes(2);
        expect(byId("brickReportTakenBack")?.textContent).toBe("Taken back");
    });

    it("asks Orbit nothing for a line older than 24 hours", async () => {
        vi.setSystemTime(NOW + TAKE_BACK_MS + 1);
        part = new BrickReportLine({ target, props: { reports: [{ ...report, id: "note-old" }], messageAt: NOW } });
        await settle();
        expect(game.status).not.toHaveBeenCalled();
    });

    it("checks a private receipt with the original key and clears the reference on withdrawal", async () => {
        game.status.mockResolvedValueOnce({
            state: "live",
            words: "",
            receipt: { reference: "RC-1234ABCD", status: "working", frequency: "recurring", symptom: "stale_job" },
        });
        part = new BrickReportSheet({ target, props: { isOpen: true, report, messageAt: NOW }, intro: false });
        await settle();
        expect(text()).toContain("RC-1234ABCD");
        expect(text()).toContain("Computer returned an earlier job");
        expect(text()).toContain("In progress · Reported more than once");
        expect(text()).not.toContain(report.key);
        game.status.mockResolvedValueOnce({ state: "taken_back", words: "" });
        byId("privateReceipt")?.querySelector("button")?.click();
        await settle();
        expect(game.status).toHaveBeenLastCalledWith(report.id, report.key, "en-US");
        expect(byId("privateReceipt")).toBeNull();
    });

    it("says what came of Check for updates: nothing new, couldn't check, or the new state on its own", async () => {
        const receipt = { reference: "RC-1234ABCD", status: "new", frequency: "recorded" };
        const live = { state: "live", words: "", receipt };
        game.status.mockResolvedValueOnce(live);
        part = new BrickReportSheet({ target, props: { isOpen: true, report, messageAt: NOW }, intro: false });
        await settle();
        const button = () => byId("brickReportCheck") as HTMLButtonElement;
        const said = () => byId("brickReportChecked")?.textContent?.trim();
        expect(said()).toBe("");
        let answer: (value: typeof live) => void = () => undefined;
        game.status.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                })
        );
        button().click();
        await tick();
        expect(button().disabled).toBe(true);
        expect(button().textContent?.trim()).toBe("Checking…");
        answer(live);
        await settle();
        expect(button().disabled).toBe(false);
        expect(said()).toBe("No change yet");
        game.status.mockResolvedValueOnce(null);
        button().click();
        await settle();
        expect(said()).toBe("We couldn’t check. Try again.");
        game.status.mockResolvedValueOnce({ ...live, receipt: { ...receipt, status: "working" } });
        button().click();
        await settle();
        expect(said()).toBe("");
        expect(text()).toContain("In progress");
    });

    it("says a report closed as works-as-meant is closed, not fixed", async () => {
        game.status.mockResolvedValueOnce({
            state: "live",
            words: "",
            receipt: { reference: "RC-1234ABCD", status: "not_a_problem", frequency: "recorded" },
        });
        part = new BrickReportSheet({ target, props: { isOpen: true, report, messageAt: NOW }, intro: false });
        await settle();
        expect(text()).toContain("Closed · Working as intended");
        // Reported once: the line says where it stands and nothing more
        expect(text()).not.toContain("Closed · Working as intended ·");
    });

    it.each([
        ["not_working", "Closed · We’re not working on this now"],
        ["no_longer", "Closed · No longer reported"],
        ["built", "Built"],
    ] as const)("has a line for %s", async (status, line) => {
        game.status.mockResolvedValueOnce({
            state: "live",
            words: "",
            receipt: { reference: "RC-1234ABCD", status, frequency: "recorded" },
        });
        part = new BrickReportSheet({ target, props: { isOpen: true, report, messageAt: NOW }, intro: false });
        await settle();
        expect(byId("privateReceipt")?.textContent).toContain(line);
    });

    it("shows the note as kept, what is never sent, and the person's words as they would go, not sent yet", async () => {
        part = new BrickReportSheet({ target, props: { isOpen: true, report, messageAt: NOW }, intro: false });
        await settle();
        expect(byId("brickReportKind")?.textContent?.trim()).toBe("Problem · Pages");
        expect(byId("brickReportTitle")?.textContent).toBe("Failed: read_page");
        expect(byId("brickReportRetried")?.textContent).toBe("Yes, before sending the report.");
        expect(text()).toContain("Your text hasn’t been sent yet Links on my listings page do nothing when tapped.");
        expect(text()).toContain("Only the text shown here will be added to the report.");
        expect(text()).toContain(
            "The report includes the problem type, the affected feature, what the Brick was doing, what went wrong and whether it tried again. It also says which Universe version this was and whether the Brick used its owner’s AI key. For an App, Universe may use the connection number to identify the App. Your name, chat messages, links and files aren’t included automatically. We send the text you add only when you choose Send my words."
        );
        expect(game.addWords).not.toHaveBeenCalled();
        // What became of it is read from Orbit when it opens
        expect(game.status).toHaveBeenCalledWith("note-1", "key-1234567890abcdef", "en-US");
    });

    it('a check that repeated an alert reads "Problem · Checks and goals" with the title "Repeated an alert", and says what is and is not sent (mock "tell once", frame 6)', async () => {
        const [repeated] = readBrickReports(BRICK_SENDER, {
            msgtype: "m.text",
            body: "Sent.",
            [BRICK_REPORTS_KEY]: [field({ area: "tasks", title: "Repeated an alert", retried: false, wordsDraft: "" })],
        });
        expect(repeated.area).toBe("tasks");
        part = new BrickReportSheet({
            target,
            props: { isOpen: true, report: repeated, messageAt: NOW },
            intro: false,
        });
        await settle();
        expect(byId("brickReportKind")?.textContent?.trim()).toBe("Problem · Checks and goals");
        expect(byId("brickReportTitle")?.textContent).toBe("Repeated an alert");
        expect(text()).toContain(
            "For an App, Universe may use the connection number to identify the App. Your name, chat messages, links and files aren’t included automatically."
        );
    });

    it("sends the person's words only when they press Send, exactly as shown", async () => {
        game.addWords.mockResolvedValue({
            outcome: "sent",
            words: "Links on my listings page do nothing when tapped.",
        });
        part = new BrickReportSheet({ target, props: { isOpen: true, report, messageAt: NOW }, intro: false });
        await settle();
        byId("brickReportSendWords")?.click();
        await settle();
        expect(game.addWords).toHaveBeenCalledWith(
            "note-1",
            "key-1234567890abcdef",
            "Links on my listings page do nothing when tapped."
        );
        expect(byId("brickReportWordsSent")?.textContent).toBe("Links on my listings page do nothing when tapped.");
        expect(byId("brickReportSendWords")).toBeNull();
        expect(byId("brickReportWordsDraft")).toBeNull();
    });

    it("says when the words did not go", async () => {
        game.addWords.mockResolvedValueOnce({ outcome: "failed" }).mockResolvedValueOnce({ outcome: "too_late" });
        part = new BrickReportSheet({ target, props: { isOpen: true, report, messageAt: NOW }, intro: false });
        await settle();
        byId("brickReportSendWords")?.click();
        await settle();
        expect(byId("brickReportWordsProblem")?.textContent?.trim()).toBe("We couldn’t send your text. Try again.");
        byId("brickReportSendWords")?.click();
        await settle();
        expect(byId("brickReportWordsProblem")?.textContent?.trim()).toBe(
            "You can add text within 24 hours of sending the report."
        );
        expect(byId("brickReportSendWords")).toBeNull();
    });

    it("shows what another device did: taken back there, or words already sent", async () => {
        game.status.mockResolvedValueOnce({ state: "taken_back", words: "" });
        part = new BrickReportSheet({ target, props: { isOpen: true, report, messageAt: NOW }, intro: false });
        await settle();
        expect(byId("brickReportSheetTakenBack")?.textContent).toBe("Taken back");
        expect(byId("brickReportTakeBack")).toBeNull();
        expect(byId("brickReportSendWords")).toBeNull();
        part.$destroy();
        takenBackReports.set(new Set());
        game.status.mockResolvedValueOnce({ state: "live", words: "Sent from my phone." });
        part = new BrickReportSheet({ target, props: { isOpen: true, report, messageAt: NOW }, intro: false });
        await settle();
        expect(byId("brickReportWordsSent")?.textContent).toBe("Sent from my phone.");
        expect(byId("brickReportSendWords")).toBeNull();
    });

    it("holds the receipt of the newest answer only: none when it gives none, never an older read's", async () => {
        const receipt = { reference: "RC-ABCD1234", status: "new", frequency: "recorded" };
        const live = { state: "live", words: "", receipt };
        game.status.mockResolvedValueOnce(live);
        await readReportStatus("note-r", "key");
        expect(get(privateReceipts).get("note-r")).toEqual(receipt);
        // Orbit not answering changes nothing; an answer with no receipt takes it away
        game.status.mockResolvedValueOnce(null);
        await readReportStatus("note-r", "key");
        expect(get(privateReceipts).get("note-r")).toEqual(receipt);
        game.status.mockResolvedValueOnce({ state: "not_found", words: "" });
        await readReportStatus("note-r", "key");
        expect(get(privateReceipts).has("note-r")).toBe(false);
        // A slow first read that ends after a second one does not put back what it saw
        let finish: (answer: typeof live) => void = () => undefined;
        game.status
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        finish = resolve;
                    })
            )
            .mockResolvedValueOnce({ ...live, receipt: { ...receipt, status: "fixed" } });
        const first = readReportStatus("note-r", "key");
        await readReportStatus("note-r", "key");
        finish(live);
        await first;
        expect(get(privateReceipts).get("note-r")).toMatchObject({ status: "fixed" });
        // A later read that gets no answer does not cancel an earlier one still on its way
        game.status
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        finish = resolve;
                    })
            )
            .mockResolvedValueOnce(null);
        const slow = readReportStatus("note-r", "key");
        await readReportStatus("note-r", "key");
        finish(live);
        await slow;
        expect(get(privateReceipts).get("note-r")).toEqual(receipt);
    });

    it("a read that answers after the note was taken back does not put its receipt back", async () => {
        const receipt = { reference: "RC-1234ABCD", status: "new", frequency: "recorded" };
        let finish: (value: { state: string; words: string; receipt?: object }) => void = () => {};
        game.status.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finish = resolve;
                })
        );
        const slow = readReportStatus("note-late", "key");
        takenBackReports.set(new Set(["note-late"]));
        finish({ state: "live", words: "", receipt });
        await slow;
        expect(get(privateReceipts).has("note-late")).toBe(false);
    });

    it("a note with no words and not tried again shows neither", async () => {
        part = new BrickReportSheet({
            target,
            props: { isOpen: true, report: { ...report, retried: false, wordsDraft: "" }, messageAt: NOW },
            intro: false,
        });
        await settle();
        expect(byId("brickReportRetried")).toBeNull();
        expect(byId("brickReportWordsDraft")).toBeNull();
        expect(byId("brickReportSendWords")).toBeNull();
    });

    it("takes it back, and the line under the answer says so", async () => {
        game.takeBack.mockResolvedValue("taken");
        const line = document.createElement("div");
        document.body.appendChild(line);
        const under = new BrickReportLine({ target: line, props: { reports: [report], messageAt: NOW } });
        part = new BrickReportSheet({ target, props: { isOpen: true, report, messageAt: NOW }, intro: false });
        await settle();
        byId("brickReportTakeBack")?.click();
        await settle();
        expect(game.takeBack).toHaveBeenCalledWith("note-1", "key-1234567890abcdef");
        expect(game.closeModal).toHaveBeenCalled();
        expect(line.querySelector('[data-testid="brickReportTakenBack"]')?.textContent).toBe("Taken back");
        under.$destroy();
        line.remove();
    });

    it("a take-back that ends after its sheet was closed, and another opened, never closes that other sheet", async () => {
        let finish: (outcome: "taken") => void = () => undefined;
        game.takeBack.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finish = resolve;
                })
        );
        const first = new BrickReportSheet({ target, props: { isOpen: true, report, messageAt: NOW }, intro: false });
        await settle();
        byId("brickReportTakeBack")?.click();
        // Sheet A is closed while Orbit is still asked, and sheet B opens
        first.$destroy();
        part = new BrickReportSheet({
            target,
            props: { isOpen: true, report: { ...report, id: "note-other" }, messageAt: NOW },
            intro: false,
        });
        finish("taken");
        await settle();
        expect(game.closeModal).not.toHaveBeenCalled();
        expect(byId("brickReportSheet")).not.toBeNull();
    });

    it("says when taking it back did not work, and when it is too late", async () => {
        game.takeBack.mockResolvedValueOnce("failed").mockResolvedValueOnce("too_late");
        part = new BrickReportSheet({ target, props: { isOpen: true, report, messageAt: NOW }, intro: false });
        await settle();
        byId("brickReportTakeBack")?.click();
        await settle();
        expect(byId("brickReportProblem")?.textContent?.trim()).toBe("We couldn’t take back the report. Try again.");
        byId("brickReportTakeBack")?.click();
        await settle();
        expect(byId("brickReportProblem")?.textContent?.trim()).toBe(
            "You can take back the report within 24 hours of sending it. Deleting the chat won’t withdraw it."
        );
        expect(byId("brickReportTakeBack")).toBeNull();
        expect(game.closeModal).not.toHaveBeenCalled();
    });

    it("offers no Take it back after 24 hours", async () => {
        vi.setSystemTime(NOW + TAKE_BACK_MS + 1);
        part = new BrickReportSheet({ target, props: { isOpen: true, report, messageAt: NOW }, intro: false });
        await settle();
        expect(byId("brickReportTakeBack")).toBeNull();
        expect(byId("brickReportDone")).not.toBeNull();
    });
});
