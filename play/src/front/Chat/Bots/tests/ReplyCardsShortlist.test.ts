/**
 * The shortlist card of a Brick's reply (reply cards, step 2c): what is drawn, what each tap sends, and that a tap never sends twice,
 * for a stale card, or for another account. English and Arabic come from the real strings.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable } from "svelte/store";
import { buildReplyBlocks, parseReplyBlocks, type ShortlistCard } from "@workadventure/shared-utils/src/ReplyCards";
import { lampShortlist } from "@workadventure/shared-utils/src/ReplyCards/fixtures";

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
    previewedLinkOf: () => undefined,
}));
vi.mock("../../LinkPreview/openChatLinkHere", () => ({ openChatLinkHere: vi.fn() }));
vi.mock("../../../Artifacts/openArtifactLink", () => ({ openArtifactLink: () => false }));

import ShortlistCardView from "../ReplyCards/ShortlistCard.svelte";
import ReplyCardsView from "../ReplyCards/ReplyCards.svelte";
import { REPLY_CARDS_CONTEXT, type CardPick, type ReplyCardsActions } from "../ReplyCards/replyCardsContext";
import { letterOf } from "../ReplyCards/letterTile";
import { messageCardTaps, type MessageCardTaps } from "../ReplyCards/cardTaps";

const card = lampShortlist as ShortlistCard;

function actionsWith(overrides: Partial<ReplyCardsActions> = {}) {
    const send = vi.fn<(words: string, pick?: CardPick) => Promise<void>>(() => Promise.resolve());
    const holdPicture = vi.fn((reference: string) => {
        void reference;
        return { url: Promise.resolve<string | undefined>(undefined), release: vi.fn() };
    });
    const actions: ReplyCardsActions = {
        accountId: () => "@me:matrix.test",
        usable: () => true,
        send,
        holdPicture,
        ...overrides,
    };
    return { actions, send, holdPicture };
}

describe("the shortlist card", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void; $set: (props: Record<string, unknown>) => void } | undefined;

    beforeEach(() => {
        strings = "en-US";
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    function draw(
        actions: ReplyCardsActions | undefined,
        props: {
            stale?: boolean;
            card?: ShortlistCard;
            messageId?: string;
            cardIndex?: number;
            botName?: string;
            taps?: MessageCardTaps;
        } = {}
    ) {
        shown = new ShortlistCardView({
            target,
            props: {
                card: props.card ?? card,
                botName: props.botName ?? "Nora",
                stale: props.stale ?? false,
                messageId: props.messageId,
                cardIndex: props.cardIndex,
                ...(props.taps ? { taps: props.taps } : {}),
            },
            context: new Map(actions ? [[REPLY_CARDS_CONTEXT, actions]] : []),
        });
        return target;
    }
    /** The card goes (the reply is shown as text): what it was drawn in is emptied. */
    function leave() {
        shown?.$destroy();
        shown = undefined;
        target.replaceChildren();
    }
    const buttons = (label: string) =>
        Array.from(target.querySelectorAll("button")).filter((button) => button.textContent?.trim() === label);

    it("shows each item with its shop, price, rating, ONE link of title and shop with the real domain beside it, and I prefer this", () => {
        draw(actionsWith().actions);
        const rows = target.querySelectorAll("li");
        expect(rows).toHaveLength(3);
        expect(rows[0].textContent).toContain("Lumo Fold Lamp");
        expect(rows[0].textContent).toContain("Lumo Store");
        expect(rows[0].textContent).toContain("KWD 14.500");
        expect(rows[0].textContent).toContain("★ 4.6");
        const links = rows[0].querySelectorAll("a");
        expect(links).toHaveLength(1);
        const open = links[0];
        expect(open.getAttribute("href")).toBe("https://lumo-store.example/fold");
        expect(open.getAttribute("rel")).toBe("noopener noreferrer");
        expect(open.getAttribute("target")).toBe("_blank");
        // The title and the shop are the one link; its spoken name says where it goes
        expect(open.textContent).toContain("Lumo Fold Lamp");
        expect(open.textContent).toContain("Lumo Store");
        expect(open.getAttribute("aria-label")).toBe("Lumo Fold Lamp at Lumo Store, opens outside Universe");
        // The real domain is plain text beside it
        expect(rows[0].querySelector(".site")?.textContent).toBe("lumo-store.example");
        expect(buttons("I prefer this")).toHaveLength(3);
        // ONE shared line above the choices names the Brick by its own name, not on every button
        expect(target.textContent).toContain("Choosing sends your preference to Nora. It won't place an order.");
        expect(target.textContent?.match(/Choosing sends/g)).toHaveLength(1);
        expect(target.textContent).not.toContain("Brick");
        expect(buttons("Ask Nora to compare these 3")).toHaveLength(1);
        // Each button's spoken name says which item and that it sends a message
        expect(buttons("I prefer this")[0].getAttribute("aria-label")).toBe(
            "I prefer the Lumo Fold Lamp, sends a message to Nora"
        );
        // One real control per item for sending; the picture and tile are hidden from a screen reader
        expect(target.querySelectorAll(".picture-box[aria-hidden='true']")).toHaveLength(3);
    });

    it("has no outside picture: a tile with the shop's letter stands in until (or instead of) a stored picture", () => {
        draw(actionsWith().actions);
        expect(target.querySelector("img")).toBeNull();
        expect(Array.from(target.querySelectorAll(".tile")).map((tile) => tile.textContent)).toEqual(["L", "A", "B"]);
    });

    it("Pick sends the person's own sentence, once", async () => {
        const { actions, send } = actionsWith();
        draw(actions);
        buttons("I prefer this")[0].click();
        await tick();
        expect(send).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledWith("I prefer the Lumo Fold Lamp from Lumo Store.", undefined);
    });

    it("says which card and item a tap was about, so the Brick can tell it from typed words", async () => {
        const { actions, send } = actionsWith();
        draw(actions, { messageId: "$card-message" });
        buttons("I prefer this")[1].click();
        await tick();
        await tick();
        expect(send).toHaveBeenLastCalledWith(expect.any(String), { event: "$card-message", card: 0, item: 1 });
        await tick();
        buttons("Ask Nora to compare these 3")[0].click();
        await tick();
        expect(send).toHaveBeenLastCalledWith(expect.any(String), {
            event: "$card-message",
            card: 0,
            compare: true,
        });
    });

    it("says which of the reply's cards a tap was about, since two cards can have the same item numbers", async () => {
        const { actions, send } = actionsWith();
        draw(actions, { messageId: "$card-message", cardIndex: 2 });
        buttons("I prefer this")[0].click();
        await tick();
        await tick();
        expect(send).toHaveBeenLastCalledWith(expect.any(String), { event: "$card-message", card: 2, item: 0 });
        await tick();
        buttons("Ask Nora to compare these 3")[0].click();
        await tick();
        expect(send).toHaveBeenLastCalledWith(expect.any(String), { event: "$card-message", card: 2, compare: true });
    });

    it("cuts nothing: a long title and shop are shown whole and sent whole, so every word that is sent was readable", async () => {
        const long = `Lumo Lamp ${"very ".repeat(12)}end`;
        const shop = `Shop ${"name ".repeat(12)}tail`;
        const longCard = {
            ...card,
            items: [{ ...card.items[0], title: long, source: shop }],
        } as ShortlistCard;
        const { actions, send } = actionsWith();
        draw(actions, { card: longCard });
        const shownName = target.querySelector(".name b")?.textContent ?? "";
        expect(shownName).toBe(long);
        expect(shownName.endsWith("…")).toBe(false);
        expect(target.querySelector(".shop")?.textContent?.trim()).toBe(shop);
        buttons("I prefer this")[0].click();
        await tick();
        const [words] = send.mock.calls[0];
        expect(words).toBe(`I prefer the ${long} from ${shop}.`);
    });

    it("Compare names every item whole, and only a list of two or more offers it", async () => {
        const items = [1, 2, 3].map((n) => ({
            title: `Lamp ${n} ${"long ".repeat(25)}end`,
            link: `https://shop${n}.example/p`,
        }));
        const longCard = { kind: "shortlist", compare: true, items } as unknown as ShortlistCard;
        const { actions, send } = actionsWith();
        draw(actions, { card: longCard });
        buttons("Ask Nora to compare these 3")[0].click();
        await tick();
        const [words] = send.mock.calls[0];
        expect(words).toContain("end");
        expect(words.startsWith("Compare the Lamp 1 ")).toBe(true);
        shown?.$destroy();
        target.replaceChildren();
        // Two items are enough; the button names the count
        draw(actionsWith().actions, { card: { ...card, items: card.items.slice(0, 2) } as ShortlistCard });
        expect(buttons("Ask Nora to compare these 2")).toHaveLength(1);
    });

    it("shows the real domain whole beside the link, even a long look-alike: nothing is cut from it", () => {
        const lookalike = "amazon.com.lumo-deals-and-offers.example";
        const longCard = {
            ...card,
            items: [{ ...card.items[0], link: `https://${lookalike}/p` }],
        } as ShortlistCard;
        draw(actionsWith().actions, { card: longCard });
        expect(target.querySelector(".site")?.textContent).toBe(lookalike);
        expect(target.querySelector("a")?.getAttribute("href")).toBe(`https://${lookalike}/p`);
    });

    it("shows a short site whole", () => {
        draw(actionsWith().actions);
        expect(target.querySelector(".site")?.textContent).toBe("lumo-store.example");
    });

    it("an item with no page is plain words, with its button and no link", () => {
        draw(actionsWith().actions, {
            card: {
                kind: "shortlist",
                items: [{ title: "Plain A", source: "Shop A" }, { title: "Plain B" }],
            } as ShortlistCard,
        });
        expect(target.querySelectorAll("a")).toHaveLength(0);
        expect(buttons("I prefer this")).toHaveLength(2);
    });

    it("never calls the Brick 'Brick': a card with no known name is only read, with no taps", () => {
        draw(actionsWith().actions, { botName: "" });
        expect(buttons("I prefer this")).toHaveLength(0);
        expect(target.textContent).not.toContain("Choosing sends");
        expect(target.querySelectorAll("a")).toHaveLength(3);
    });

    it("wraps a long Brick name in the shared line and the compare button, never cutting it", () => {
        const name = "Nora the Very Careful Desk Lamp Researcher ".repeat(3).trim();
        draw(actionsWith().actions, { botName: name });
        expect(target.textContent).toContain(`preference to ${name}.`);
        expect(buttons(`Ask ${name} to compare these 3`)).toHaveLength(1);
    });

    it("Ask to compare sends one sentence naming every item", async () => {
        const { actions, send } = actionsWith();
        draw(actions);
        buttons("Ask Nora to compare these 3")[0].click();
        await tick();
        expect(send).toHaveBeenCalledTimes(1);
        const words = send.mock.calls[0][0];
        expect(words).toMatch(/^Compare the Lumo Fold Lamp, Mush Mini,? and Classic Arm Lamp\.$/);
    });

    it("ignores a second tap while the first is on its way, so one message goes", async () => {
        let finish: () => void = () => undefined;
        const slowSend = vi.fn(
            () =>
                new Promise<void>((resolve) => {
                    finish = resolve;
                })
        );
        const { actions, send } = actionsWith({ send: slowSend });
        draw(actions);
        const [first, second] = buttons("I prefer this");
        first.click();
        first.click();
        second.click();
        await tick();
        expect(slowSend).toHaveBeenCalledTimes(1);
        expect(send).not.toHaveBeenCalled();
        finish();
        await tick();
        await tick();
        expect(target.textContent).toContain("Sent");
    });

    it("keeps what a tap did when the reply is drawn again (shown as text and back), a tap still on its way included", async () => {
        let finish: () => void = () => undefined;
        const slowSend = vi.fn(
            () =>
                new Promise<void>((resolve) => {
                    finish = resolve;
                })
        );
        const { actions } = actionsWith({ send: slowSend });
        const taps = messageCardTaps();
        draw(actions, { taps });
        buttons("I prefer this")[0].click();
        await tick();
        expect(target.textContent).toContain("Sending");
        // the person shows the reply as text and back: a new card is drawn on the same message
        leave();
        draw(actions, { taps });
        await tick();
        expect(target.textContent).toContain("Sending");
        // no second message goes while the first is on its way, from the new card either
        buttons("I prefer this")[1].click();
        await tick();
        expect(slowSend).toHaveBeenCalledTimes(1);
        finish();
        await tick();
        await tick();
        expect(target.textContent).toContain("Sent");
        leave();
        draw(actions, { taps });
        await tick();
        expect(target.textContent).toContain("Sent");
        expect(buttons("I prefer this")[0].disabled).toBe(true);
    });

    it("keeps a failed send and lets it be tried again after the card is drawn again", async () => {
        const failing = vi.fn(() => Promise.reject(new Error("offline")));
        const { actions } = actionsWith({ send: failing });
        const taps = messageCardTaps();
        draw(actions, { taps });
        buttons("I prefer this")[0].click();
        await tick();
        await tick();
        leave();
        draw(actions, { taps });
        await tick();
        expect(buttons("I prefer this")[0].disabled).toBe(false);
        buttons("I prefer this")[0].click();
        await tick();
        expect(failing).toHaveBeenCalledTimes(2);
    });

    it("does not send the same pick twice after it went", async () => {
        const { actions, send } = actionsWith();
        draw(actions);
        buttons("I prefer this")[1].click();
        await tick();
        await tick();
        const again = buttons("I prefer this")[1];
        expect(again.disabled).toBe(true);
        again.click();
        await tick();
        expect(send).toHaveBeenCalledTimes(1);
    });

    it("keeps the button for a normal retry when the chat did not take the words (offline), with no duplicate", async () => {
        const send = vi
            .fn<(words: string) => Promise<void>>()
            .mockRejectedValueOnce(new Error("offline"))
            .mockResolvedValue(undefined);
        draw(actionsWith({ send }).actions);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        buttons("I prefer this")[0].click();
        await tick();
        await tick();
        expect(target.textContent).toContain("Could not send. Tap to try again.");
        expect(buttons("I prefer this")[0].disabled).toBe(false);
        buttons("I prefer this")[0].click();
        await tick();
        await tick();
        expect(send).toHaveBeenCalledTimes(2);
        expect(buttons("I prefer this")[0].disabled).toBe(true);
        warn.mockRestore();
    });

    it("sends nothing for another account, or a chat the account has left", async () => {
        let account = "@me:matrix.test";
        const changed = actionsWith({ accountId: () => account });
        draw(changed.actions);
        account = "@someone-else:matrix.test";
        buttons("I prefer this")[0].click();
        await tick();
        expect(changed.send).not.toHaveBeenCalled();
        shown?.$destroy();
        target.replaceChildren();

        const left = actionsWith({ usable: () => false });
        draw(left.actions);
        buttons("I prefer this")[0].click();
        await tick();
        expect(left.send).not.toHaveBeenCalled();
        expect(target.textContent).toContain("Could not send");
    });

    it("has no taps for a card of an edited or deleted message, only the links", () => {
        draw(actionsWith().actions, { stale: true });
        expect(buttons("I prefer this")).toHaveLength(0);
        expect(buttons("Ask Nora to compare these 3")).toHaveLength(0);
        expect(target.textContent).not.toContain("Choosing sends");
        expect(target.querySelectorAll("a").length).toBe(3);
        expect(target.textContent).toContain("out of date");
    });

    it("has only the links when there is no chat to act in", () => {
        draw(undefined);
        expect(buttons("I prefer this")).toHaveLength(0);
        expect(target.querySelectorAll("a").length).toBe(3);
    });

    it("does not make a link of anything that is not a web address", () => {
        draw(actionsWith().actions, {
            card: {
                kind: "shortlist",
                items: [{ title: "Odd", link: "javascript:alert(1)" }, { title: "Plain" }],
            } as ShortlistCard,
        });
        expect(target.querySelectorAll("a")).toHaveLength(0);
    });

    it("says it in Arabic, mirrored by the page, with the shop's own letter", async () => {
        strings = "ar-SA";
        const { actions, send } = actionsWith();
        draw(actions);
        expect(buttons("أفضّل هذا")).toHaveLength(3);
        expect(target.textContent).toContain("عند الاختيار، تُرسل تفضيلك إلى Nora دون شراء أي شيء.");
        expect(target.querySelector("a")?.getAttribute("aria-label")).toBe(
            "Lumo Fold Lamp من Lumo Store، يفتح خارج يونيفرس"
        );
        buttons("أفضّل هذا")[0].click();
        await tick();
        expect(send).toHaveBeenCalledWith("أفضّل Lumo Fold Lamp من Lumo Store.", undefined);
        expect(letterOf("مصباح")).toBe("م");
    });
});

describe("a picture of a card", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void; $set: (props: Record<string, unknown>) => void } | undefined;
    beforeEach(() => {
        strings = "en-US";
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    const withPicture = (media: string): ShortlistCard => ({
        kind: "shortlist",
        items: [{ title: "Lumo Fold Lamp", source: "Lumo Store", picture: { source: "page", media } }],
    });

    it("shows the stored picture through the chat's own authorized route, and lets it go when the card goes", async () => {
        const release = vi.fn();
        const hold = vi.fn((reference: string) => {
            void reference;
            return { url: Promise.resolve<string | undefined>("blob:abc"), release };
        });
        const { actions, holdPicture } = actionsWith({ holdPicture: hold });
        shown = new ShortlistCardView({
            target,
            props: { card: withPicture("mxc://matrix.test/abc"), botName: "Nora" },
            context: new Map([[REPLY_CARDS_CONTEXT, actions]]),
        });
        await tick();
        await tick();
        expect(hold).toHaveBeenCalledWith("mxc://matrix.test/abc");
        expect(holdPicture).not.toHaveBeenCalled();
        expect(target.querySelector("img")?.getAttribute("src")).toBe("blob:abc");
        shown.$destroy();
        shown = undefined;
        expect(release).toHaveBeenCalledTimes(1);
    });

    it("draws a picture that comes after the words on the same card, and goes back to the tile when it is taken away", async () => {
        const releases: Array<ReturnType<typeof vi.fn>> = [];
        const hold = vi.fn((reference: string) => {
            const release = vi.fn();
            releases.push(release);
            return { url: Promise.resolve<string | undefined>(`blob:${reference.split("/").pop()}`), release };
        });
        const { actions } = actionsWith({ holdPicture: hold });
        shown = new ShortlistCardView({
            target,
            props: {
                card: { kind: "shortlist", items: [{ title: "Lumo Fold Lamp", source: "Lumo Store" }] },
                botName: "Nora",
            },
            context: new Map([[REPLY_CARDS_CONTEXT, actions]]),
        });
        await tick();
        expect(hold).not.toHaveBeenCalled();
        expect(target.querySelector(".tile")).not.toBeNull();
        // the pictures event arrives: the same card instance gets the picture
        shown.$set({ card: withPicture("mxc://matrix.test/abc") });
        await tick();
        await tick();
        expect(target.querySelector("img")?.getAttribute("src")).toBe("blob:abc");
        // another picture replaces it: the first is let go
        shown.$set({ card: withPicture("mxc://matrix.test/def") });
        await tick();
        await tick();
        expect(releases[0]).toHaveBeenCalledTimes(1);
        expect(target.querySelector("img")?.getAttribute("src")).toBe("blob:def");
        // the pictures event is removed: the tile comes back and the hold is let go
        shown.$set({ card: { kind: "shortlist", items: [{ title: "Lumo Fold Lamp", source: "Lumo Store" }] } });
        await tick();
        expect(releases[1]).toHaveBeenCalledTimes(1);
        expect(target.querySelector("img")).toBeNull();
        expect(target.querySelector(".tile")).not.toBeNull();
    });

    it("falls back to the tile when the picture cannot be had, and keeps the words and buttons", async () => {
        const { actions } = actionsWith({
            holdPicture: () => ({ url: Promise.resolve<string | undefined>(undefined), release: vi.fn() }),
        });
        shown = new ShortlistCardView({
            target,
            props: { card: withPicture("mxc://matrix.test/gone"), botName: "Nora" },
            context: new Map([[REPLY_CARDS_CONTEXT, actions]]),
        });
        await tick();
        await tick();
        expect(target.querySelector("img")).toBeNull();
        expect(target.querySelector(".tile")?.textContent).toBe("L");
        expect(target.textContent).toContain("Lumo Fold Lamp");
        expect(
            Array.from(target.querySelectorAll("button")).some(
                (button) => button.textContent?.trim() === "I prefer this"
            )
        ).toBe(true);
    });

    it("never loads a media reference on another chat server: tile only, nothing asked", async () => {
        const { actions, holdPicture } = actionsWith();
        shown = new ShortlistCardView({
            target,
            props: { card: withPicture("mxc://other.example/abc"), botName: "Nora" },
            context: new Map([[REPLY_CARDS_CONTEXT, actions]]),
        });
        await tick();
        expect(holdPicture).not.toHaveBeenCalled();
        expect(target.querySelector("img")).toBeNull();
        expect(target.querySelector(".tile")).not.toBeNull();
    });

    it.each(["https://evil.example/a.png", "http://evil.example/a.png", "data:image/png;base64,AAAA", "blob:x", ""])(
        "never loads an address that is not a media reference of the chat (%s): tile only, nothing asked",
        async (media) => {
            const { actions, holdPicture } = actionsWith();
            shown = new ShortlistCardView({
                target,
                props: { card: withPicture(media), botName: "Nora" },
                context: new Map([[REPLY_CARDS_CONTEXT, actions]]),
            });
            await tick();
            expect(holdPicture).not.toHaveBeenCalled();
            expect(target.querySelector("img")).toBeNull();
            expect(target.querySelector(".tile")).not.toBeNull();
        }
    );

    it("takes the first whole character for the tile: an emoji, a combined letter and a script without capitals", () => {
        expect(letterOf("👨‍👩‍👧 Family")).toBe("👨‍👩‍👧");
        expect(letterOf("élan")).toBe("É");
        expect(letterOf("  ")).toBe("·");
        expect(letterOf(undefined)).toBe("·");
    });

    it("still gives a letter in a browser without Intl.Segmenter (the first code point)", () => {
        const original = (Intl as unknown as { Segmenter?: unknown }).Segmenter;
        (Intl as unknown as { Segmenter?: unknown }).Segmenter = undefined;
        try {
            expect(letterOf("lumo")).toBe("L");
            expect(letterOf("مصباح")).toBe("م");
            expect(letterOf("👍 Lamp")).toBe("👍");
            expect(letterOf("  ")).toBe("·");
        } finally {
            (Intl as unknown as { Segmenter?: unknown }).Segmenter = original;
        }
    });
});

describe("a reply with cards between its words", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void; $set: (props: Record<string, unknown>) => void } | undefined;
    beforeEach(() => {
        strings = "en-US";
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    it("draws the words, the card and the words, in that order", async () => {
        const built = buildReplyBlocks([
            { text: "Three warm lamps." },
            { card: lampShortlist },
            { text: "Compare them?" },
        ]);
        if (!built.ok) throw new Error("does not build");
        const read = parseReplyBlocks(built.reply.body, built.reply.blocks);
        shown = new ReplyCardsView({
            target,
            props: {
                segments: read.segments,
                content: readable({
                    body: built.reply.body,
                    url: undefined,
                    urls: undefined,
                    filename: undefined,
                    fileNames: undefined,
                }),
                botName: "Nora",
            },
            context: new Map([[REPLY_CARDS_CONTEXT, actionsWith().actions]]),
        });
        await tick();
        const parts = Array.from(target.querySelectorAll('.message-body, [data-testid="replyCardShortlist"]')).map(
            (part) => (part.matches('[data-testid="replyCardShortlist"]') ? "card" : (part.textContent ?? "").trim())
        );
        expect(parts).toEqual(["Three warm lamps.", "card", "Compare them?"]);
        // The card's own text is drawn once, as the card, never again as words
        expect(target.textContent?.match(/Lumo Fold Lamp/g)).toHaveLength(1);
    });
});
