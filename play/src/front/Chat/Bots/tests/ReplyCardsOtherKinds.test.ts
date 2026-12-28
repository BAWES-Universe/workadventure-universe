/**
 * The compare, steps, facts and colours cards of a Brick's reply: what is drawn, what the one tap sends, that a colour is copied and nothing
 * is sent for it, and who is counted in a room. English and Arabic come from the real strings.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, readable, writable } from "svelte/store";
import { buildReplyBlocks, parseReplyBlocks, type ReplyCard } from "@workadventure/shared-utils/src/ReplyCards";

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
        locale: { subscribe: (run: (value: string) => void) => store(strings).subscribe(run) },
    };
});
vi.mock("../../LinkPreview/ChatLinkKind", () => ({
    classifyChatLink: () => ({ kind: "web" }),
    previewedLinkOf: (body: string | undefined) => body,
}));
vi.mock("../../LinkPreview/openChatLinkHere", () => ({ openChatLinkHere: vi.fn() }));

import ReplyCardsView from "../ReplyCards/ReplyCards.svelte";
import { REPLY_CARDS_CONTEXT, type CardPick, type ReplyCardsActions } from "../ReplyCards/replyCardsContext";
import { previewRepeatsACard } from "../ReplyCards/replyCardLinks";
import { peopleInRoom, quietIn } from "../roomPeople";

const compare: ReplyCard = {
    kind: "compare",
    title: "Compare 2 lamps",
    columns: [
        { title: "Lumo Fold", source: "Lumo Store", link: "https://lumo-store.example/fold" },
        { title: "Mush Mini", source: "Atelier Home", link: "https://atelier-home.example/mush" },
    ],
    rows: [{ label: "Size", values: ["Folds flat", "Small"] }],
    best: { column: 0, reason: "It folds flat" },
};
const steps: ReplyCard = {
    kind: "steps",
    title: "Renew passport",
    steps: [
        { label: "Book", state: "done" },
        { label: "Photos", state: "next" },
        { label: "Office", state: "todo" },
    ],
};
const facts: ReplyCard = {
    kind: "facts",
    title: "Flight booked",
    facts: [{ label: "Seat", value: "23A" }],
    link: "https://airline.example/trip",
};
const colours: ReplyCard = { kind: "colours", colours: [{ name: "Violet", hex: "#8629fc" }] };

function segmentsOf(card: ReplyCard) {
    const built = buildReplyBlocks([{ card }]);
    if (!built.ok) throw new Error("does not build");
    return parseReplyBlocks(built.reply.body, built.reply.blocks).segments;
}

describe("the other reply cards", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void } | undefined;
    const send = vi.fn<(words: string, pick?: CardPick) => Promise<void>>(() => Promise.resolve());
    const actions: ReplyCardsActions = {
        accountId: () => "@me:matrix.test",
        usable: () => true,
        send,
        holdPicture: () => ({ url: Promise.resolve(undefined), release: () => {} }),
    };

    beforeEach(() => {
        strings = "en-US";
        send.mockClear();
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    async function draw(card: ReplyCard, props: { stale?: boolean; botName?: string } = {}) {
        const Component = ReplyCardsView as unknown as new (options: unknown) => { $destroy: () => void };
        shown = new Component({
            target,
            props: {
                segments: segmentsOf(card),
                content: readable({ body: "", url: undefined }),
                botName: props.botName ?? "Nora",
                stale: props.stale ?? false,
                messageId: "$m",
            },
            context: new Map([[REPLY_CARDS_CONTEXT, actions]]),
        });
        await tick();
    }
    const text = () => target.textContent?.replace(/\s+/g, " ") ?? "";

    it("shows where each name leads in the compare table, not only for the pick", async () => {
        await draw(compare);
        const sites = Array.from(target.querySelectorAll("table th.name .site"), (site) => site.textContent);
        expect(sites).toEqual(["lumo-store.example", "atelier-home.example"]);
    });

    it("draws a compare and sends the preference for the pick, once", async () => {
        await draw(compare);
        expect(target.querySelector('[data-testid="replyCardCompare"]')).not.toBeNull();
        expect(text()).toContain("My pick: Lumo Fold · It folds flat");
        expect(text()).toContain("Choosing sends your preference to Nora. It won't place an order.");
        const button = target.querySelector("button.pick") as HTMLButtonElement;
        expect(button.textContent?.trim()).toBe("I prefer the Lumo Fold");
        button.click();
        button.click();
        await tick();
        expect(send.mock.calls).toEqual([
            ["I prefer the Lumo Fold from Lumo Store.", { event: "$m", card: 0, item: 0 }],
        ]);
    });

    it("opens a compared thing's page with a plain link that sends nothing", async () => {
        await draw(compare);
        const links = [...target.querySelectorAll("a")].map((link) => link.getAttribute("href"));
        expect(links).toContain("https://lumo-store.example/fold");
        expect(links).toContain("https://atelier-home.example/mush");
        for (const link of target.querySelectorAll("a")) expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    });

    it("only reads a compare when the message changed or the Brick has no name", async () => {
        await draw(compare, { stale: true });
        expect(target.querySelector("button.pick")).toBeNull();
        shown?.$destroy();
        await draw(compare, { botName: " " });
        expect(target.querySelector("button.pick")).toBeNull();
    });

    it("draws steps with how many are done and marks the next one, with no button", async () => {
        await draw(steps);
        expect(text()).toContain("Renew passport · 1 of 3 done");
        expect(text()).toContain("Photos · next");
        expect(target.querySelector("button")).toBeNull();
    });

    it("draws facts with their one link beside its real site", async () => {
        await draw(facts);
        expect(text()).toContain("Seat23A");
        expect(target.querySelector("a")?.getAttribute("href")).toBe("https://airline.example/trip");
        expect(text()).toContain("airline.example");
    });

    it("copies a colour's code and sends nothing", async () => {
        const writeText = vi.fn(() => Promise.resolve());
        Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
        await draw(colours);
        (target.querySelector("button") as HTMLButtonElement).click();
        await Promise.resolve();
        await tick();
        expect(writeText).toHaveBeenCalledWith("#8629fc");
        expect(text()).toContain("Copied #8629fc");
        expect(send).not.toHaveBeenCalled();
    });

    it("says so when a colour cannot be copied", async () => {
        const writeText = vi.fn(() => Promise.reject(new Error("no")));
        Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
        await draw(colours);
        (target.querySelector("button") as HTMLButtonElement).click();
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
        expect(text()).toContain("Could not copy");
    });

    it("has its own words in Arabic", async () => {
        strings = "ar-SA";
        await draw(steps);
        expect(text()).toContain("اكتمل 1 من 3");
        expect(text()).toContain("التالي");
    });

    it("needs no second link preview for a link a compare or facts card draws", () => {
        expect(previewRepeatsACard("https://atelier-home.example/mush", segmentsOf(compare))).toBe(true);
        expect(previewRepeatsACard("https://airline.example/trip", segmentsOf(facts))).toBe(true);
        expect(previewRepeatsACard("https://elsewhere.example/", segmentsOf(compare))).toBe(false);
    });
});

describe("who is in a room", () => {
    const rooms = new Map([
        ["https://play.test/@/a/b/lounge#start", { users: [{}, {}, { isBot: true }] }],
        ["https://play.test/@/a/b/hall", { users: [{}] }],
        [undefined, { users: [{}] }],
    ]);

    it("counts the people of that room only, never bots", () => {
        expect(peopleInRoom(rooms, "https://play.test/@/a/b/lounge")).toBe(2);
    });

    it("says none for a room it knows nothing about, or an address that is none", () => {
        expect(peopleInRoom(rooms, "https://play.test/@/other/world/room")).toBe(0);
        expect(peopleInRoom(rooms, "not an address")).toBe(0);
    });
});

describe("whether a room is quiet", () => {
    const url = "https://play.test/@/a/b/lounge";

    it("is quiet until someone there starts talking, whatever a Brick or another room is doing", () => {
        const talking = writable(false);
        const rooms = new Map([
            [url + "#start", { users: [{ inConversation: talking }, { isBot: true, inConversation: readable(true) }] }],
            ["https://play.test/@/a/b/hall", { users: [{ inConversation: readable(true) }] }],
        ]);
        const quiet = quietIn(rooms, url);
        expect(get(quiet)).toBe(true);
        const seen: boolean[] = [];
        const stop = quiet.subscribe((value) => seen.push(value));
        talking.set(true);
        stop();
        expect(seen).toEqual([true, false]);
    });

    it("is not quiet while someone there is on a voice call with a Brick", () => {
        const onACall = writable(true);
        const rooms = new Map([[url, { users: [{ inConversation: readable(false), onACall }] }]]);
        const quiet = quietIn(rooms, url);
        expect(get(quiet)).toBe(false);
        onACall.set(false);
        expect(get(quiet)).toBe(true);
    });
});
