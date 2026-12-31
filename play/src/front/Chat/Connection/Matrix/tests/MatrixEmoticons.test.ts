import { afterEach, describe, expect, it } from "vitest";
import { emoticonsAsNames, forwardPictures, readEmojiOrigin, readEmoticons } from "../MatrixEmoticons";
import { universeEmojis } from "../../../../Components/EmojiPicker/customEmoji";

const picture = (name: string) => `<img data-mx-emoticon src="mxc://matrix.test/${name}" alt=":${name}:">`;

afterEach(() => universeEmojis.set(undefined));

describe("emoticonsAsNames", () => {
    it("puts each picture back as its name and leaves the rest of the words", () => {
        expect(emoticonsAsNames(`<b>tea</b> ${picture("karak")} and <img data-mx-emoticon alt="chai">`)).toBe(
            "<b>tea</b> :karak: and :chai:"
        );
    });

    it("leaves words with no emoji picture exactly as they were", () => {
        const words = `a &quot;b&quot; <br/> <img src="x">`;
        expect(emoticonsAsNames(words)).toBe(words);
    });

    it("takes no longer for a long reply that never closes its tag", () => {
        const started = performance.now();
        emoticonsAsNames("<img data-mx-emoticon ".repeat(3000));
        expect(performance.now() - started).toBeLessThan(1000);
    });
});

describe("readEmoticons", () => {
    it("downloads no more than fifty pictures of one message", () => {
        const formatted = Array.from({ length: 80 }, (_, index) => picture(`tea_${index}`)).join(" ");
        const read = readEmoticons({ formatted_body: formatted });
        expect(Object.keys(read ?? {})).toHaveLength(50);
        expect(read?.tea_0?.mxc).toBe("mxc://matrix.test/tea_0");
        expect(read?.tea_50).toBeUndefined();
    });
});

describe("the copy of a picture that a reaction or a forward carries", () => {
    afterEach(() => universeEmojis.set(undefined));

    it("is read only when it is on the chat's own media", () => {
        const said = (mxc: string) => ({ "com.bawes.emojis": { tea: { id: "t", universeId: "u", mxc } } });
        expect(readEmojiOrigin(said("mxc://chat.test/tea"), "tea")).toEqual({
            id: "t",
            universeId: "u",
            mxc: "mxc://chat.test/tea",
        });
        expect(readEmojiOrigin(said("https://track.example/tea.png"), "tea")).toEqual({ id: "t", universeId: "u" });
    });

    it("keeps one already there, and sends an emoji it cannot copy as it was", async () => {
        universeEmojis.set({ universeId: "u", universeName: "Here", canAdd: false, emojis: [] });
        const kept = { id: "a", universeId: "other", mxc: "mxc://chat.test/a" };
        const gone = { id: "gone", universeId: "u" };
        const elsewhere = { id: "b", universeId: "other" };
        await expect(
            forwardPictures({} as never, { wordsEmojis: { a: kept, gone }, noteEmojis: { b: elsewhere } })
        ).resolves.toEqual({ wordsEmojis: { a: kept, gone }, noteEmojis: { b: elsewhere } });
    });
});
