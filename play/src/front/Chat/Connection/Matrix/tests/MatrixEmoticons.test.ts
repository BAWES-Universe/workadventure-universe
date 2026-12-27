import { afterEach, describe, expect, it } from "vitest";
import { emoticonsAsNames, readEmoticons } from "../MatrixEmoticons";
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
