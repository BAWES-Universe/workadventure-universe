import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    emojiIsFromHere,
    addUniverseEmoji,
    customEmojiFor,
    enterRoomForEmojis,
    universeEmojis,
    universeEmojisByName,
    whyNotHere,
} from "../customEmoji";
import { drawCustomEmojis } from "../customEmojiHtml";
import EmojiWords from "../EmojiWords.svelte";
import Reaction from "../../../Chat/Components/Room/Reaction.svelte";
import { ProximityChatMessageReaction } from "../../../Chat/Connection/Proximity/ProximityMessageRelations";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import type { ChatMessageContent } from "../../../Chat/Connection/ChatConnection";
import {
    emoticonContent,
    emoticonsAsNames,
    readEmoticons,
    universeEmojisIn,
    UNIVERSE_EMOJIS_KEY,
} from "../../../Chat/Connection/Matrix/MatrixEmoticons";

const KARAK = {
    id: "e1",
    name: "karak",
    url: "http://cdn.test/karak.webp",
    animated: false,
    addedByName: null,
    canRemove: false,
};
const UNIVERSE = { universeId: "u1", universeName: "BAWES", emojis: [KARAK], canAdd: true };

const fetched = vi.fn((url: string, _init?: RequestInit) => {
    if (url.endsWith("emojis/list")) return Promise.resolve(new Response(JSON.stringify(UNIVERSE)));
    if (url.includes("emojis/add")) {
        return Promise.resolve(new Response(JSON.stringify({ error: "name_taken" }), { status: 409 }));
    }
    return Promise.resolve(new Response("picture"));
});

const SERVER = { address: "http://pusher.test/", token: () => "token" };

const pictureFor = (name: string) => (name === "karak" ? KARAK.url : undefined);

describe("a universe's own emojis", () => {
    beforeEach(async () => {
        localStorage.clear();
        vi.stubGlobal("fetch", fetched);
        enterRoomForEmojis("http://play.test/@/bawes/office/lobby", SERVER);
        await vi.waitFor(() => expect(get(universeEmojis)).toBeDefined());
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.clearAllMocks();
    });

    it("remember the name of the universe whose list was given", () => {
        expect(JSON.parse(localStorage.getItem("universeEmojiNames") ?? "{}")).toEqual({ u1: "BAWES" });
    });

    it("are known by name once the room is entered, asked with the person's token", () => {
        expect(get(universeEmojisByName).get("karak")).toEqual(KARAK);
        expect(customEmojiFor(":karak:")).toEqual(KARAK);
        expect(customEmojiFor("karak")).toBeUndefined();
        expect(fetched).toHaveBeenCalledWith(
            "http://pusher.test/emojis/list",
            expect.objectContaining({ headers: { Authorization: "token", "Content-Type": "application/json" } })
        );
    });

    it("are dropped on entering another room", () => {
        enterRoomForEmojis("http://play.test/@/other/office/lobby", SERVER);
        expect(get(universeEmojis)).toBeUndefined();
    });

    it("say why one could not be added", async () => {
        await expect(addUniverseEmoji("karak", new Blob(["x"]))).rejects.toMatchObject({ code: "name_taken" });
    });

    it("are drawn in words, not in code or a link's text", () => {
        expect(drawCustomEmojis("<p>tea :nope:karak: now</p>", pictureFor)).toBe(
            `<p>tea :nope<img class="custom-emoji" src="${KARAK.url}" alt=":karak:" title=":karak:"> now</p>`
        );
        const kept = '<code>:karak:</code><pre>:karak:</pre><a href="http://x.test">:karak:</a>';
        expect(drawCustomEmojis(kept, pictureFor)).toBe(kept);
        // The words of an address or a tag are never touched
        const attribute = '<span title=":karak:">:other:</span>';
        expect(drawCustomEmojis(attribute, pictureFor)).toBe(attribute);
    });

    it("go to a private chat as pictures other Matrix apps show, the words unchanged", async () => {
        const client = {
            getHomeserverUrl: () => "http://matrix.test",
            uploadContent: vi.fn(() => Promise.resolve({ content_uri: "mxc://matrix.test/abc" })),
        };
        const named = universeEmojisIn("tea :karak: and :nope:");
        expect(named).toEqual([KARAK]);
        const content = await emoticonContent(client as never, "tea :karak:\nand :nope:", named);
        expect(content).toEqual({
            format: "org.matrix.custom.html",
            formatted_body:
                'tea <img data-mx-emoticon src="mxc://matrix.test/abc" alt=":karak:" title=":karak:" height="32"><br>and :nope:',
            [UNIVERSE_EMOJIS_KEY]: { karak: { id: "e1", universeId: "u1" } },
        });
        // Uploaded once
        await emoticonContent(client as never, ":karak:", named);
        expect(client.uploadContent).toHaveBeenCalledTimes(1);

        expect(readEmoticons(content!)).toEqual({
            karak: { mxc: "mxc://matrix.test/abc", id: "e1", universeId: "u1" },
        });
        expect(emoticonsAsNames(String(content!.formatted_body))).toBe("tea :karak:<br>and :nope:");
    });

    it("take another app's emoji name without its colons, and names written back to back", async () => {
        const bare = '<img data-mx-emoticon src="mxc://matrix.test/abc" alt="karak">';
        expect(emoticonsAsNames(`tea ${bare}`)).toBe("tea :karak:");
        const client = {
            getHomeserverUrl: () => "http://matrix.test",
            uploadContent: vi.fn(() => Promise.resolve({ content_uri: "mxc://matrix.test/abc" })),
        };
        const content = await emoticonContent(client as never, ":nope:karak:", universeEmojisIn(":nope:karak:"));
        expect(content?.formatted_body).toMatch(/^:nope<img data-mx-emoticon [^>]*alt=":karak:"[^>]*>$/);
    });

    it("are drawn in the words under a file, and left as typed when they are not the universe's", () => {
        const target = document.createElement("div");
        const words = new EmojiWords({
            target,
            props: {
                content: { body: "", universeEmoji: true } as ChatMessageContent,
                words: "tea :karak: :nope:",
            },
        });
        expect(target.textContent).toBe("tea  :nope:");
        expect(target.querySelector("img")?.getAttribute("src")).toBe(KARAK.url);
        words.$destroy();
    });

    it("take no picture from anywhere but the chat's server", () => {
        const formatted_body = '<img data-mx-emoticon src="http://evil.test/x.png" alt=":karak:">';
        expect(readEmoticons({ formatted_body })).toBeUndefined();
    });
});

describe("an emoji a reaction or a forward names", () => {
    const universe = {
        universeId: "u1",
        universeName: "Here",
        canAdd: false,
        emojis: [{ id: "k1", name: "karak", url: "blob:k", animated: false, addedByName: null, canRemove: false }],
    };

    it("is drawn here only when it is this universe's and still here", () => {
        expect(emojiIsFromHere({ id: "k1", universeId: "u1" }, universe)).toBe(true);
        expect(emojiIsFromHere({ id: "k1", universeId: "u2" }, universe)).toBe(false);
        // Removed, then another added under the same name
        expect(emojiIsFromHere({ id: "old", universeId: "u1" }, universe)).toBe(false);
        expect(emojiIsFromHere(undefined, universe)).toBe(false);
    });

    it("says why it is not drawn, naming only a universe the person has been in", () => {
        localStorage.setItem("universeEmojiNames", JSON.stringify({ u2: "Tea House" }));
        expect(whyNotHere([{ id: "k1", universeId: "u1" }], universe)).toBeUndefined();
        expect(whyNotHere([{ id: "old", universeId: "u1" }], universe)).toEqual({ why: "removed" });
        expect(whyNotHere([{ id: "x", universeId: "u2" }], universe)).toEqual({
            why: "elsewhere",
            universeName: "Tea House",
        });
        // Never been there: no name. From two places: no one name
        expect(whyNotHere([{ id: "x", universeId: "u3" }], universe)).toEqual({ why: "elsewhere" });
        expect(
            whyNotHere(
                [
                    { id: "x", universeId: "u2" },
                    { id: "y", universeId: "u3" },
                ],
                universe
            )
        ).toEqual({ why: "elsewhere" });
        // Another app says nothing about where: nothing is claimed
        expect(whyNotHere([undefined, {}], universe)).toBeUndefined();
        expect(whyNotHere([{ id: "x", universeId: "u2" }], undefined)).toBeUndefined();
        localStorage.clear();
    });
});

describe("a reaction chip with a universe's own emoji", () => {
    const karak = { id: "k1", name: "karak", url: "blob:k", animated: false, addedByName: null, canRemove: false };

    function chip(reaction: ProximityChatMessageReaction) {
        reaction.users.set("someone", { chatId: "someone" } as never);
        const target = document.createElement("div");
        const drawn = new Reaction({ target, props: { reaction } });
        const picture = target.querySelector("img")?.getAttribute("src");
        const text = target.querySelector(".emoji")?.textContent;
        drawn.$destroy();
        return { picture, text };
    }

    it("is drawn nearby, and reads as its name when the person meant another universe's", () => {
        universeEmojis.set({ universeId: "u1", universeName: "Here", canAdd: false, emojis: [karak] });
        expect(chip(new ProximityChatMessageReaction(":karak:", () => {})).picture).toBe("blob:k");

        const elsewhere = new ProximityChatMessageReaction(":karak:", () => {});
        Object.assign(elsewhere, { universeEmoji: false });
        expect(chip(elsewhere)).toEqual({ picture: undefined, text: ":karak:" });
        universeEmojis.set(undefined);
    });

    it("says who reacted without a colon running into the name's own", () => {
        loadLocale("en-US");
        setLocale("en-US");
        const label = (key: string) => {
            const reaction = new ProximityChatMessageReaction(key, () => {});
            reaction.users.set("sara", { chatId: "sara", username: "Sara" } as never);
            const target = document.createElement("div");
            const drawn = new Reaction({ target, props: { reaction } });
            const said = target.querySelector("button")?.getAttribute("aria-label");
            drawn.$destroy();
            return said;
        };
        expect(label(":party:")).toBe("Sara reacted with :party:");
        expect(label("👍")).toBe("Reacted with 👍: Sara");
    });
});
