import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { fromRows } from "../../../../Components/EmojiPicker/emojiData";
import type * as EmojiData from "../../../../Components/EmojiPicker/emojiData";
import type { Emoji, EmojiRow } from "../../../../Components/EmojiPicker/emojiData";
import rows from "../../../../Components/EmojiPicker/emojiData.json";
import { universeEmojis } from "../../../../Components/EmojiPicker/customEmoji";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import { emojisMatching, namesAsEmoji } from "../EmojiNameTyping";
import MessageInput from "../MessageInput.svelte";

const all = fromRows(rows as unknown as EmojiRow[], { version: 99, joins: () => true });

// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../../Components/EmojiPicker/emojiData", async (original) => {
    const real = await original<typeof EmojiData>();
    return { ...real, loadedEmojis: () => all, loadEmojis: () => Promise.resolve(all) };
});

const names = (query: string, uses: Record<string, number> = {}, from: Emoji[] = all) =>
    emojisMatching(from, query, uses).map((row) => row.name);

beforeAll(() => {
    loadLocale("en-US");
    setLocale("en-US");
});

describe("the names listed for what is typed", () => {
    it("lists :gr as the approved drawing does", () => {
        expect(names("gr").slice(0, 8)).toEqual([
            "grinning",
            "grin",
            "grimacing",
            "green_heart",
            "grey_heart",
            "grapes",
            "green_apple",
            // The drawing had green_salad here; by Discord's names 🥗 is :salad:
            "green_book",
        ]);
    });

    it("lists :smile with the exact name, then names starting that way, holding it, and described by it", () => {
        const found = names("smile");
        expect(found[0]).toBe("smile");
        expect(found.indexOf("smiley")).toBeLessThan(found.indexOf("sweat_smile"));
        expect(found.indexOf("sweat_smile")).toBeLessThan(found.indexOf("heart_eyes"));
        expect(found).toEqual(expect.arrayContaining(["smile_cat", "slight_smile", "laughing", "blush", "grin"]));
    });

    it("puts the emoji this person uses first, the most used on top, as Discord does", () => {
        expect(names("smile", { "😅": 5, "😍": 2 }).slice(0, 3)).toEqual(["sweat_smile", "heart_eyes", "smile"]);
    });

    it("lists the happy faces for :happy, which is no emoji's name", () => {
        expect(names("happy")).toContain("grinning");
    });
});

describe("names left in words that are being sent", () => {
    it.each([
        [":smile:", "😄"],
        ["hi&nbsp;:kiss: and :joy:", "hi&nbsp;💋 and 😂"],
        [":smile::joy:", "😄😂"],
        ["one\n:+1:", "one\n👍"],
    ])("turns %s into %s", (words, sent) => {
        expect(namesAsEmoji(words, all)).toBe(sent);
    });

    it.each([
        "10:30:45",
        "key:smile:",
        "https://example.com/(:smile:",
        "`:smile:`",
        "```\n:smile:\n```",
        "``:smile:``",
        "`` a ` :smile: ``",
        "````\n```\n:smile:\n````",
        "``:smile:` still open",
        ":happy:",
        ":nothing_here:",
    ])("leaves %s alone", (words) => {
        expect(namesAsEmoji(words, all)).toBe(words);
    });
});

it("leaves a name the universe's own emoji has, which travels as its name", () => {
    expect(namesAsEmoji(":smile: :joy:", all, 0, new Set(["smile"]))).toBe(":smile: 😂");
});

it("turns names that follow a closed code span, however many backticks fence it", () => {
    expect(namesAsEmoji("``a ` b`` :smile: `c` :joy:", all)).toBe("``a ` b`` 😄 `c` 😂");
});

describe("typing a name in the message box", () => {
    let box: HTMLDivElement;
    let component: MessageInput;
    const sent = vi.fn();

    beforeEach(async () => {
        localStorage.clear();
        sent.mockClear();
        const target = document.body.appendChild(document.createElement("div"));
        component = new MessageInput({
            target,
            props: {
                message: "",
                dataTestid: "box",
                messageInput: undefined as unknown as HTMLDivElement,
                onKeyDown: (event: KeyboardEvent) => {
                    if (event.key === "Enter") sent(box.textContent);
                },
            },
        });
        await tick();
        box = target.querySelector<HTMLDivElement>('[data-testid="box"]') as HTMLDivElement;
        box.focus();
    });

    afterEach(() => {
        component.$destroy();
        universeEmojis.set(undefined);
        document.body.innerHTML = "";
    });

    /** Types as a keyboard does: the words change around the cursor, then the box is told. */
    async function type(words: string) {
        for (const char of words) {
            const selection = window.getSelection() as Selection;
            if (!(box.lastChild instanceof Text)) box.appendChild(document.createTextNode(""));
            const text = box.lastChild as Text;
            text.appendData(char);
            selection.collapse(text, text.length);
            box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: char }));
            // One key at a time, as typed
            // eslint-disable-next-line no-await-in-loop
            await tick();
        }
    }

    function press(key: string) {
        const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        box.dispatchEvent(event);
        return event;
    }

    const options = () =>
        [...document.querySelectorAll('[data-testid="emojiNameOption"]')].map((row) => row.textContent?.trim());
    const heading = () => document.querySelector('[data-testid="emojiNameHeading"]')?.textContent?.trim();
    const selected = () => document.querySelector('[aria-selected="true"]')?.textContent;

    it("opens after two letters, says what is matched and closes on Esc until another colon", async () => {
        await type(":s");
        expect(options()).toEqual([]);
        await type("m");
        expect(heading()?.replace(/[\u2066\u2069]/g, "")).toBe("Emoji matching :sm");
        expect(options().length).toBeGreaterThan(8);

        press("Escape");
        await tick();
        expect(options()).toEqual([]);
        await type("i");
        expect(options()).toEqual([]);
        await type(" :sm");
        expect(options().length).toBeGreaterThan(0);
    });

    it("moves with the arrows and picks with Enter, without sending", async () => {
        await type("hi :kiss");
        expect(selected()).toContain(":kiss:");
        press("ArrowDown");
        press("ArrowUp");
        await tick();
        expect(press("Enter").defaultPrevented).toBe(true);
        await tick();
        expect(box.textContent).toBe("hi 💋\u00a0");
        expect(sent).not.toHaveBeenCalled();
        expect(options()).toEqual([]);

        press("Enter");
        expect(sent).toHaveBeenCalledOnce();
    });

    it("picks with Tab and with a tap", async () => {
        await type(":smile");
        press("Tab");
        expect(box.textContent).toBe("😄\u00a0");
        await type(":joy");
        document.querySelector<HTMLElement>('[data-testid="emojiNameOption"]')?.click();
        expect(box.textContent).toBe("😄\u00a0😂\u00a0");
    });

    it.each([
        [":smile:", "😄"],
        [":kiss:", "💋"],
        ["so :joy:", "so 😂"],
        [":Smile:", "😄"],
        [":x:", "❌"],
    ])("turns %s into the emoji at the closing colon", async (words, shown) => {
        await type(words);
        expect(box.textContent).toBe(shown);
        expect(options()).toEqual([]);
    });

    it.each([":happy:", "10:30", "see https://a.b/:smile:", "`:smile:", "``a ` :smile:", "note:smile:"])(
        "leaves %s as typed",
        async (words) => {
            await type(words);
            expect(box.textContent).toBe(words);
        }
    );

    it("lists the universe's own with its picture and the universe's name, and types them as :name:", async () => {
        universeEmojis.set({
            universeId: "u1",
            universeName: "BAWES",
            canAdd: false,
            emojis: [
                { id: "1", name: "karak", url: "blob:karak", animated: false, addedByName: null, canRemove: false },
            ],
        });
        await type(":ka");
        const first = document.querySelector('[data-testid="emojiNameOption"]') as HTMLElement;
        expect(first.textContent).toContain(":karak:");
        expect(first.textContent).toContain("BAWES");
        expect(first.querySelector("img")?.getAttribute("src")).toBe("blob:karak");

        press("Enter");
        await tick();
        expect(box.querySelector("img[data-composer-emoji]")?.getAttribute("data-composer-emoji")).toBe("karak");
    });
});
