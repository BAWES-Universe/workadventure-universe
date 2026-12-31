/**
 * The cards of a long file review (mock "File handoff", redrawn 25 Dec): how far it is with Stop, the finished review with how many files
 * are fine, need a look or were not read and each problem linked to its place, and not finished. English and Arabic come from the real strings.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, writable } from "svelte/store";
import JSZip from "jszip";
import type { ReviewCard } from "@workadventure/shared-utils/src/ReviewCard";

let strings: "en-US" | "ar-SA" = "en-US";
vi.mock("../../../../i18n/i18n-svelte", async () => {
    const { readable: store } = await import("svelte/store");
    const { i18nObject } = await import("../../../../i18n/i18n-util");
    const { loadAllLocales } = await import("../../../../i18n/i18n-util.sync");
    loadAllLocales();
    return {
        default: {
            subscribe: (run: (value: unknown) => void) =>
                store(i18nObject(strings === "ar-SA" ? "ar-SA" : "en-US")).subscribe(run),
        },
    };
});
const viewer = vi.hoisted(() => ({ openChatFileInViewer: vi.fn() }));
vi.mock("../../../FileViewer/openFileViewer", () => viewer);

import { zipNameText } from "@workadventure/shared-utils/src/ZipNames";
import BotReviewCard from "../BotReviewCard.svelte";
import { readBotReview, retiredReviews } from "../BotReview";
import { memberNamed, openReviewPlace } from "../openReviewPlace";
import { REPLY_CARDS_CONTEXT, type ReplyCardsActions } from "../ReplyCards/replyCardsContext";

const base: ReviewCard = {
    v: 1,
    card: "progress",
    review: "rev-1",
    file: { name: "review-pack.zip", bytes: 2_400_000, archive: true },
    state: "running",
    found: 12,
    readHere: 10,
    reviewed: 0,
    cantRead: [
        { name: "Salaries.xlsx", reason: "locked" },
        { name: "Budget 2019.doc", reason: "old_format" },
    ],
    cantReadMore: 0,
    flagged: 0,
    toLook: 0,
    notYet: [],
    notYetMore: 0,
    problems: [],
    problemsMore: 0,
    computer: true,
};

function actionsWith(overrides: Partial<ReplyCardsActions> = {}) {
    const send = vi.fn(() => Promise.resolve());
    const stopReview = vi.fn(() => Promise.resolve());
    const actions: ReplyCardsActions = {
        accountId: () => "@me:matrix.test",
        usable: () => true,
        send,
        stopReview,
        reviewedFile: vi.fn(() => Promise.resolve({ url: "blob:pack" })),
        holdPicture: () => ({ url: Promise.resolve(undefined), release: vi.fn() }),
        ...overrides,
    };
    return { actions, send, stopReview };
}

let target: HTMLElement;
let shown: { $destroy: () => void } | undefined;

beforeEach(() => {
    strings = "en-US";
    viewer.openChatFileInViewer.mockClear();
    target = document.createElement("div");
    document.body.appendChild(target);
});
afterEach(() => {
    shown?.$destroy();
    shown = undefined;
    target.remove();
    vi.unstubAllGlobals();
});

function draw(card: ReviewCard, actions: ReplyCardsActions = actionsWith().actions) {
    const review = writable<ReviewCard | undefined>(card);
    shown = new BotReviewCard({
        target,
        props: { review, messageId: "$card" },
        context: new Map([[REPLY_CARDS_CONTEXT, actions]]),
    });
    return review;
}
/** What is read, with a space between the pieces a layout sets apart. */
function words(): string {
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    const pieces: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) pieces.push(node.textContent ?? "");
    return pieces.join(" ").replace(/\s+/g, " ").trim();
}
/** The row of the finished card that opens a problem's place. */
const row = (problem: string) =>
    Array.from(target.querySelectorAll<HTMLElement>("[data-testid=botReviewProblem] button")).find(
        (one) => one.querySelector(".t")?.textContent?.trim() === problem
    );
const button = (label: string) =>
    Array.from(target.querySelectorAll("button")).find((one) => one.textContent?.trim() === label);

describe("the review cards", () => {
    const done: ReviewCard = {
        ...base,
        card: "finished",
        state: "finished",
        found: 10,
        readHere: 9,
        reviewed: 9,
        flagged: 2,
        toLook: 2,
        cantRead: [{ name: "Scans.7z", reason: "other" }],
        problems: [
            { file: "Supplier-A.pdf", path: "contracts/Supplier-A.pdf", text: "Total doesn't add up", page: 3 },
            { file: "Prices.xlsx", path: "Prices.xlsx", text: "Same item, two prices", tab: 2 },
        ],
    };

    it("works as one card: a ring with how far it is, the file it is on, one quiet line and Stop", async () => {
        const { actions, stopReview, send } = actionsWith();
        const review = draw({ ...base, readHere: 10, reviewed: 4, toLook: 1, now: "Supplier-E.pdf" }, actions);
        expect(words()).toContain("4/10");
        expect(words()).toContain("Checking your files");
        expect(words()).toContain("Reading Supplier-E.pdf");
        expect(words()).toContain("1 thing to look at so far");
        // What could not be read waits for the finished card
        expect(words()).not.toContain("Salaries.xlsx");
        expect(target.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow")).toBe("4");
        expect(target.querySelectorAll("button")).toHaveLength(1);
        review.set({ ...base, reviewed: 5, toLook: 0 });
        await tick();
        expect(words()).toContain("5/10");
        expect(words()).toContain("Nothing to look at so far");
        button("Stop")?.click();
        await tick();
        expect(stopReview).toHaveBeenCalledWith("rev-1", "$card");
        expect(send).not.toHaveBeenCalled();
        expect(button("Stopping…")?.disabled).toBe(true);
    });

    it("says it is finished, with nothing to stop, until the finished card takes its place", async () => {
        const review = draw({ ...base, reviewed: 9, readHere: 10 });
        review.set({ ...base, reviewed: 10, readHere: 10, state: "finished" });
        await tick();
        expect(words()).toContain("10/10");
        expect(words()).toContain("Review finished");
        expect(words()).not.toContain("so far");
        expect(target.querySelector("button")).toBeNull();
    });

    it("offers Stop again when nothing changed for ten seconds", async () => {
        vi.useFakeTimers();
        try {
            draw({ ...base, card: "progress", reviewed: 6, cantRead: [] });
            button("Stop")?.click();
            await tick();
            await vi.advanceTimersByTimeAsync(10_000);
            expect(button("Stop")?.disabled).toBe(false);
            expect(words()).toContain("Could not stop. Tap to try again.");
        } finally {
            vi.useRealTimers();
        }
    });

    it("not finished: says what is left, and offers Continue review and Report so far only when the card is asked to", async () => {
        const stopped: ReviewCard = {
            ...base,
            card: "progress",
            state: "stopped",
            reviewed: 6,
            notYet: ["G.docx", "H.docx"],
            notYetMore: 2,
            stopReason: "you_stopped",
        };
        draw(stopped);
        expect(words()).toContain("Review not finished");
        expect(words()).toContain("6/10");
        expect(words()).toContain("Not yet G.docx, H.docx and 2 more");
        expect(words()).toContain("Can't read here 2 files (locked, old Word)");
        expect(target.querySelector("button")).toBeNull();
        shown?.$destroy();
        target.replaceChildren();

        const { actions, send } = actionsWith();
        draw({ ...stopped, ask: true }, actions);
        button("Continue review")?.click();
        await tick();
        expect(send).toHaveBeenCalledWith("Continue review");
        await tick();
        expect(button("Report so far")?.disabled).toBe(true);
    });

    it("finished: how many are fine, need a look and were not read, then each problem with its place", async () => {
        draw(done);
        expect(words()).toContain("7 fine 2 to fix 1 not read");
        expect(words()).toContain("Total doesn't add up Supplier-A.pdf, page 3");
        expect(words()).toContain("Same item, two prices Prices.xlsx, tab 2");
        expect(words()).toContain("Couldn't open Scans.7z Send it as a ZIP and I'll read it");
        expect(target.querySelectorAll("button[type=button]")).toHaveLength(2);

        const zip = new JSZip();
        zip.file("contracts/Supplier-A.pdf", "pdf bytes");
        const bytes = await zip.generateAsync({ type: "arraybuffer" });
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.resolve({ arrayBuffer: () => Promise.resolve(bytes) }))
        );
        // jsdom has no blob: addresses
        URL.createObjectURL = vi.fn(() => "blob:member");
        row("Total doesn't add up")?.click();
        await vi.waitFor(() => expect(viewer.openChatFileInViewer).toHaveBeenCalledTimes(1));
        expect(viewer.openChatFileInViewer).toHaveBeenCalledWith(
            expect.objectContaining({ url: "blob:member", name: "Supplier-A.pdf", start: { page: 3 } })
        );
    });

    it("finished: a file with no page or tab is named alone, and the counts of what is not listed are kept", () => {
        draw({
            ...done,
            cantRead: [],
            problems: [{ file: "Budget.docx", path: "Budget.docx", text: "two totals differ", onComputer: true }],
            problemsMore: 4,
        });
        expect(words()).toContain("two totals differ Budget.docx · read on my computer");
        expect(words()).toContain("and 4 more in review-notes.md");
        expect(words()).toContain("0 not read");
    });

    it("offers Send beside a file another copy would fix, and it opens the message box's picker", async () => {
        const pickFiles = vi.fn();
        const { actions, send } = actionsWith({ pickFiles });
        draw(
            {
                ...done,
                problems: [],
                cantRead: [
                    { name: "Salaries.xlsx", reason: "locked" },
                    { name: "clip.bin", reason: "other" },
                ],
            },
            actions
        );
        expect(words()).toContain("Send an unlocked copy. Never type a password here.");
        expect(words()).toContain("Couldn't open clip.bin I can't read it here");
        expect(target.querySelectorAll("button")).toHaveLength(1);
        button("Send")?.click();
        await tick();
        expect(pickFiles).toHaveBeenCalledTimes(1);
        expect(send).not.toHaveBeenCalled();
        expect(words()).not.toContain("You can't send files");
        pickFiles.mockReturnValue(false);
        button("Send")?.click();
        await tick();
        expect(words()).toContain("You can't send files in this chat.");
    });

    it("when nothing in the file can be read, says what to send instead", () => {
        draw({
            ...base,
            state: "stopped",
            found: 2,
            readHere: 0,
            ask: true,
        });
        expect(words()).toContain("Couldn't open Salaries.xlsx");
        expect(words()).toContain("Send it as .docx or PDF, or I can try my computer");
        expect(button("Continue review")).toBeUndefined();
        // No count of zero above them, and no tiles of nothing
        expect(target.querySelector("[role=progressbar]")).toBeNull();
        expect(words()).not.toContain("fine");
    });

    it("says so when the file is not in this chat's loaded messages", async () => {
        const { actions } = actionsWith({ reviewedFile: () => Promise.resolve(undefined) });
        draw(
            {
                ...base,
                card: "finished",
                state: "finished",
                problems: [{ file: "a.pdf", path: "a.pdf", text: "x", page: 1 }],
            },
            actions
        );
        row("x")?.click();
        await vi.waitFor(() => expect(words()).toContain("I can't open that file from here."));
        expect(viewer.openChatFileInViewer).not.toHaveBeenCalled();
    });

    it("counts apart the problems that were never written out", () => {
        draw({ ...base, card: "finished", state: "finished", problems: [], problemsMore: 0, problemsCounted: 3 });
        expect(words()).toContain("Found but not listed: 3");
        expect(words()).not.toContain("review-notes.md");
    });

    it("says the part can't be opened when the file is here but the place in it is not", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.resolve({ arrayBuffer: () => Promise.resolve(new ArrayBuffer(64)) }))
        );
        const { actions } = actionsWith({ reviewedFile: () => Promise.resolve({ url: "blob:not-a-zip" }) });
        draw(
            {
                ...base,
                card: "finished",
                state: "finished",
                problems: [{ file: "a.pdf", path: "a.pdf", text: "x", page: 1 }],
            },
            actions
        );
        row("x")?.click();
        await vi.waitFor(() => expect(words()).toContain("I can't open that part of the file here."));
    });

    it("reads as not finished, with both ways on, when it was never ended", () => {
        draw({ ...base, card: "progress", state: "running", at: Date.now() - 61 * 60_000 });
        expect(words()).toContain("Review not finished");
        expect(button("Stop")).toBeUndefined();
    });

    it("keeps the counts, locations and resend action in Arabic when a review finishes", async () => {
        strings = "ar-SA";
        const pickFiles = vi.fn();
        const review = draw(base, actionsWith({ pickFiles }).actions);
        review.set(done);
        await tick();
        expect(words()).toContain("7 سليمة 2 للإصلاح 1 لم تُقرأ");
        expect(words()).toContain("Supplier-A.pdf، صفحة 3");
        expect(words()).toContain("Prices.xlsx، ورقة 2");
        expect(words()).toContain("تعذّر فتح Scans.7z");
        button("إرسال")?.click();
        expect(pickFiles).toHaveBeenCalledOnce();
    });

    it("is drawn in Arabic from the Arabic strings", () => {
        strings = "ar-SA";
        draw({ ...base, card: "progress", reviewed: 6, cantRead: [] });
        expect(words()).toContain("جارٍ فحص ملفاتك");
        expect(button("إيقاف")).toBeDefined();
    });
});

describe("opening a problem's place", () => {
    it("opens a tab of a single spreadsheet counted from the first sheet", async () => {
        await openReviewPlace(
            { ...base, file: { name: "Prices.xlsx", bytes: 1, archive: false } },
            { file: "Prices.xlsx", path: "Prices.xlsx", text: "x", tab: 3 },
            { url: "blob:sheet" }
        );
        expect(viewer.openChatFileInViewer).toHaveBeenCalledWith(
            expect.objectContaining({ url: "blob:sheet", name: "Prices.xlsx", start: { tab: 3 } })
        );
    });

    it("gives the viewer the whole name of a file in an archive, not the card's cut one", async () => {
        const long = `${"very long name ".repeat(12)}.pdf`;
        const zip = new JSZip();
        zip.file(`pack/${long}`, "x");
        const bytes = await zip.generateAsync({ type: "arraybuffer" });
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.resolve({ arrayBuffer: () => Promise.resolve(bytes) }))
        );
        vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:member", revokeObjectURL: () => {} }));
        const cut = `${long.slice(0, 149)}…`;
        const opened = await openReviewPlace(
            base,
            { file: cut, path: `pack/${long}`, text: "x" },
            { url: "blob:long-pack" }
        );
        expect(opened).toBe(true);
        expect(viewer.openChatFileInViewer).toHaveBeenLastCalledWith(
            expect.objectContaining({ url: "blob:member", name: long })
        );
    });

    it("opens the message the card names", async () => {
        const reviewedFile = vi.fn(() => Promise.resolve(undefined));
        const { actions } = actionsWith({ reviewedFile });
        draw(
            {
                ...base,
                card: "finished",
                state: "finished",
                file: { ...base.file, eventId: "$pack" },
                problems: [{ file: "a.pdf", path: "a.pdf", text: "x", page: 1 }],
            },
            actions
        );
        row("x")?.click();
        await vi.waitFor(() =>
            expect(reviewedFile).toHaveBeenCalledWith(base.file.name, base.file.bytes, expect.anything(), "$pack")
        );
    });

    it("finds the file inside an archive by its path, or by a name only one file has", () => {
        const names = ["pack/a/report.pdf", "pack/b/report.pdf", "pack/c/plan.pdf"];
        expect(memberNamed(names, "pack/b/report.pdf")).toBe("pack/b/report.pdf");
        expect(memberNamed(names, "plan.pdf")).toBe("pack/c/plan.pdf");
        expect(memberNamed(names, "report.pdf")).toBeUndefined();
    });

    it("finds a file whose name in the archive has two spaces or a hidden character", () => {
        expect(memberNamed(["pack/Q3  report.pdf"], "pack/Q3 report.pdf")).toBe("pack/Q3  report.pdf");
        expect(memberNamed(["pack/a\u200bb.pdf"], "a b.pdf")).toBe("pack/a\u200bb.pdf");
        // Two that read alike are not told apart by a cleaned name
        expect(memberNamed(["x  y.pdf", "x   y.pdf"], "x y.pdf")).toBeUndefined();
    });

    it("finds a file by the name the review kept: a long path cut short, a hidden character as a question mark", () => {
        const long = `pack/${"a".repeat(200)}.pdf`;
        expect(memberNamed([long, "pack/b.pdf"], `${long.slice(0, 159)}…`)).toBe(long);
        expect(memberNamed(["pack/a\u200bb.pdf"], "pack/a?b.pdf")).toBe("pack/a\u200bb.pdf");
    });

    it("reads a name the archive does not call UTF-8 the way the bot server read it", () => {
        const utf8 = new TextEncoder().encode("العقود.pdf");
        expect(zipNameText(utf8, false)).toBe("العقود.pdf");
        expect(zipNameText(new Uint8Array([0x63, 0x61, 0x66, 0x82]), false)).toBe("caf\u0082");
    });

    it("opens nothing from a zip that claims less than it holds", async () => {
        const zip = new JSZip();
        zip.file("big.pdf", new Uint8Array(1024), { compression: "DEFLATE" });
        const bytes = new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
        const view = new DataView(bytes.buffer);
        // The list at the end now says 1 byte
        for (let at = 0; at + 4 <= bytes.length; at++) {
            if (view.getUint32(at, true) === 0x02014b50) view.setUint32(at + 24, 1, true);
        }
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.resolve({ arrayBuffer: () => Promise.resolve(bytes.buffer) }))
        );
        const opened = await openReviewPlace(
            { ...base, file: { name: "lie.zip", bytes: 1, archive: true } },
            { file: "big.pdf", path: "big.pdf", text: "x" },
            { url: "blob:lie" }
        );
        expect(opened).toBe(false);
        expect(viewer.openChatFileInViewer).not.toHaveBeenCalled();
    });

    it("opens nothing when two files of the archive read as one name", async () => {
        const zip = new JSZip();
        zip.file("latin", "one");
        zip.file("utf", "two");
        // Neither name says it is UTF-8: one is written byte for byte, one as UTF-8, and both read "caf\u00e9.txt"
        const bytes = await zip.generateAsync({
            type: "arraybuffer",
            // The library takes bytes here, though its types say text
            encodeFileName: (name) =>
                Uint8Array.from(
                    name === "latin"
                        ? [0x63, 0x61, 0x66, 0xe9, 0x2e, 0x74, 0x78, 0x74]
                        : [0x63, 0x61, 0x66, 0xc3, 0xa9, 0x2e, 0x74, 0x78, 0x74]
                ) as unknown as string,
        });
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.resolve({ arrayBuffer: () => Promise.resolve(bytes) }))
        );
        const opened = await openReviewPlace(
            { ...base, file: { name: "two.zip", bytes: 1, archive: true } },
            { file: "caf\u00e9.txt", path: "caf\u00e9.txt", text: "x" },
            { url: "blob:two" }
        );
        expect(opened).toBe(false);
        expect(viewer.openChatFileInViewer).not.toHaveBeenCalled();
    });

    it("opens nothing when the archive is not a zip", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.resolve({ arrayBuffer: () => Promise.resolve(new ArrayBuffer(64)) }))
        );
        expect(await openReviewPlace(base, { file: "a.pdf", path: "a.pdf", text: "x" }, { url: "blob:rar" })).toBe(
            false
        );
        expect(viewer.openChatFileInViewer).not.toHaveBeenCalled();
    });
});

describe("a review card in a message", () => {
    it("is read from a bot's notice only", () => {
        const content = { msgtype: "m.notice", body: "x", "universe.review": base };
        const bot = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test";
        expect(readBotReview(bot, content)).toBeDefined();
        expect(readBotReview("@alice:matrix.test", content)).toBeUndefined();
        expect(readBotReview(bot, { ...content, msgtype: "m.text" })).toBeUndefined();
        expect(readBotReview(bot, content)?.alone).toBeUndefined();
        expect(readBotReview(bot, { ...content, "universe.review": { ...base, alone: true } })?.alone).toBe(true);
    });
});

describe("the chat's lines", () => {
    it("leaves out the counting message once that review's finished card is in the chat, and not before", () => {
        const counting = writable<ReviewCard | undefined>(base);
        const other = writable<ReviewCard | undefined>({ ...base, review: "rev-2", state: "finished" });
        const done = writable<ReviewCard | undefined>(undefined);
        const seen: string[][] = [];
        const stop = retiredReviews([
            { id: "$words" },
            { id: "$counting", review: counting },
            { id: "$other", review: other },
            { id: "$done", review: done },
        ]).subscribe((ids) => seen.push([...ids]));
        counting.set({ ...base, reviewed: 3 });
        counting.set({ ...base, state: "finished" });
        expect(seen).toEqual([[]]);
        done.set({ ...base, card: "finished", state: "finished" });
        counting.set({ ...base, state: "finished" });
        stop();
        expect(seen).toEqual([[], ["$counting"]]);
        expect(get(retiredReviews([{ id: "$words" }])).size).toBe(0);
    });
});
