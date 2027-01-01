import { Marked } from "marked";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    activeMention,
    askAgainWords,
    chipsInHtml,
    filterCandidates,
    insertMention,
    mentionLimitReached,
    mentionKeyAction,
    MentionAlertLimiter,
    lookalikeOfBot,
    MAX_LIST_ROWS,
    mentionChipHtml,
    mentionsMe,
    plainName,
    protectMentionNames,
    MAX_MENTIONS,
    MAX_NEARBY_MENTIONS,
    readComposer,
    shownMentions,
    withMentionAdded,
    type MentionCandidate,
} from "../Mentions";

const salma: MentionCandidate = { id: "room_12", name: "Salma", isBot: true };
const khalid: MentionCandidate = { id: "room_7", name: "Khalid", isBot: false };
const nura: MentionCandidate = { id: "room_3", name: "Núra Al Sabah", isBot: false };

describe("the @ list", () => {
    it("lists everyone for a bare @, in the order given", () => {
        expect(filterCandidates([salma, khalid], "").map((c) => c.name)).toEqual(["Salma", "Khalid"]);
    });

    it("narrows by what is typed: names that start with it first, then names with a word that does, accents ignored", () => {
        expect(filterCandidates([salma, khalid, nura], "sa").map((c) => c.name)).toEqual(["Salma", "Núra Al Sabah"]);
        expect(filterCandidates([salma, khalid, nura], "nura").map((c) => c.name)).toEqual(["Núra Al Sabah"]);
        expect(filterCandidates([salma, khalid, nura], "KH").map((c) => c.name)).toEqual(["Khalid"]);
        expect(filterCandidates([salma, khalid], "zz")).toEqual([]);
    });

    it("reads Arabic names the same way", () => {
        const arabic: MentionCandidate = { id: "room_9", name: "نورة", isBot: false };
        expect(filterCandidates([salma, arabic], "نو")).toEqual([arabic]);
        expect(plainName("Núra!")).toBe("nura");
    });
});

describe("what is sent from the box", () => {
    it("turns each chip into @Name in the words and lists who was picked, once each", () => {
        const html = `${mentionChipHtml({ id: "room_12", name: "Salma" })}&nbsp;make it more modern ${mentionChipHtml({
            id: "room_12",
            name: "Salma",
        })} and ${mentionChipHtml({ id: "room_7", name: "Khalid" })}`;
        const read = readComposer(html);
        expect(read.words).toBe("@Salma make it more modern @Salma and @Khalid");
        expect(read.mentions).toEqual([
            { id: "room_12", name: "Salma" },
            { id: "room_7", name: "Khalid" },
        ]);
    });

    it("leaves a box without chips exactly as it was", () => {
        expect(readComposer("hello<br>there &amp; you")).toEqual({ words: "hello<br>there &amp; you", mentions: [] });
    });

    it("keeps a name with markup in it as words, never as markup", () => {
        const read = readComposer(mentionChipHtml({ id: "room_5", name: `<b onclick="x">Eve</b>` }));
        expect(read.words).toBe('@&lt;b onclick="x"&gt;Eve&lt;/b&gt;');
        expect(read.mentions).toHaveLength(1);
    });

    it("does not take typed words that look like a chip for one", () => {
        const read = readComposer('&lt;span class="mention-chip" data-mention-id="room_1"&gt;@x&lt;/span&gt;');
        expect(read.mentions).toEqual([]);
    });
});

describe("a message with mentions", () => {
    it("draws each @Name of a person it mentions as a chip, wherever it stands, and marks the reader's", () => {
        const mentions = shownMentions(
            [
                { id: "room_7", name: "Khalid" },
                { id: "room_12", name: "Salma" },
            ],
            "room_7"
        );
        const html = chipsInHtml("<p>@Khalid can you ask @Salma, please?</p>", mentions);
        expect(html).toBe(
            '<p><span class="mention-chip mention-chip-me" dir="ltr">@Khalid</span> can you ask <span class="mention-chip" dir="ltr">@Salma</span>, please?</p>'
        );
        expect(mentionsMe(mentions)).toBe(true);
    });

    it("leaves @names nobody was picked for, longer names that only start the same, links and code", () => {
        const mentions = shownMentions([{ id: "room_7", name: "Al" }], "room_1");
        const html = '<p>@Alex and @Al! <a href="https://x.test/@Al">@Al</a> <code>@Al</code> mail@Al</p>';
        const drawn = chipsInHtml(html, mentions);
        expect(drawn).toContain("@Alex and ");
        expect(drawn).toContain('<span class="mention-chip" dir="ltr">@Al</span>!');
        expect(drawn).toContain('<a href="https://x.test/@Al">@Al</a>');
        expect(drawn).toContain("<code>@Al</code>");
        expect(drawn).toContain("mail@Al");
        expect(mentionsMe(mentions)).toBe(false);
    });

    it("never turns a name into markup", () => {
        const mentions = shownMentions([{ id: "room_5", name: "<img src=x onerror=alert(1)>" }], undefined);
        const drawn = chipsInHtml("<p>@&lt;img src=x onerror=alert(1)&gt; hi</p>", mentions);
        expect(drawn).not.toContain("<img");
    });

    it("tells people who share a name apart by order, so the reader's own chip is gold wherever they stand", () => {
        const mentions = shownMentions(
            [
                { id: "room_7", name: "Sara" },
                { id: "room_9", name: "Sara" },
            ],
            "room_9"
        );
        const html = chipsInHtml("<p>@Sara and @Sara</p>", mentions);
        expect(html).toBe(
            '<p><span class="mention-chip" dir="ltr">@Sara</span> and <span class="mention-chip mention-chip-me" dir="ltr">@Sara</span></p>'
        );
    });

    it("lets a pill name its person outright, and the plain words take the people left", () => {
        const mentions = shownMentions(
            [
                { id: "@a:m.test", name: "Sara" },
                { id: "@b:m.test", name: "Sara" },
            ],
            "@b:m.test"
        );
        const html = chipsInHtml('<p><a href="https://matrix.to/#/%40b%3Am.test">@Sara</a> and @Sara</p>', mentions);
        expect(html).toBe(
            '<p><span class="mention-chip mention-chip-me" dir="ltr">@Sara</span> and <span class="mention-chip" dir="ltr">@Sara</span></p>'
        );
    });

    it("changes nothing without mentions", () => {
        expect(chipsInHtml("<p>@Khalid</p>", [])).toBe("<p>@Khalid</p>");
        expect(chipsInHtml("<p>@Khalid</p>", undefined)).toBe("<p>@Khalid</p>");
    });
});

describe("typing @ in the box", () => {
    let box: HTMLDivElement | undefined;

    afterEach(() => {
        box?.remove();
        box = undefined;
    });

    function typed(text: string, html?: string): HTMLDivElement {
        box = document.createElement("div");
        box.setAttribute("contenteditable", "true");
        document.body.appendChild(box);
        if (html !== undefined) box.innerHTML = html;
        else box.textContent = text;
        const last = box.lastChild;
        if (last?.nodeType === Node.TEXT_NODE) {
            const range = document.createRange();
            range.setStart(last, (last as Text).data.length);
            range.collapse(true);
            const selection = window.getSelection()!;
            selection.removeAllRanges();
            selection.addRange(range);
        }
        return box;
    }

    it("sees a bare @ and what follows it", () => {
        expect(activeMention(typed("@"))?.query).toBe("");
        expect(activeMention(typed("@sa"))?.query).toBe("sa");
        expect(activeMention(typed("hello @sa"))?.query).toBe("sa");
        expect(activeMention(typed("(@sa"))?.query).toBe("sa");
    });

    it("does not take an @ inside a word, an e-mail address, or a finished mention for the start of one", () => {
        expect(activeMention(typed("mail@sa"))).toBeUndefined();
        expect(activeMention(typed("@sa "))).toBeUndefined();
        expect(activeMention(typed("hello"))).toBeUndefined();
    });

    it("replaces the @ and what was typed with a chip and a space, and puts the caret after it", () => {
        const field = typed("hi @sa");
        const active = activeMention(field)!;
        expect(insertMention(field, active, { id: "room_12", name: "Salma" })).toBe("added");
        expect(field.querySelector(".mention-chip")?.textContent).toBe("@Salma");
        expect(readComposer(field.innerHTML).words).toBe("hi @Salma ");
        const caret = window.getSelection()!.getRangeAt(0);
        expect(caret.collapsed).toBe(true);
        expect(caret.startContainer.textContent).toBe(" ");
    });

    it("does not take an @ typed inside a chip", () => {
        const field = typed("", `${mentionChipHtml({ id: "room_12", name: "@Salma" })}`);
        const chip = field.querySelector(".mention-chip")!;
        const range = document.createRange();
        range.setStart(chip.firstChild!, 3);
        range.collapse(true);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        expect(activeMention(field)).toBeUndefined();
    });

    it("picking someone already in the box leaves their name as words, not a second chip", () => {
        const field = typed("", `${mentionChipHtml({ id: "room_12", name: "Salma" })}&nbsp;and @sa`);
        const active = activeMention(field)!;
        expect(insertMention(field, active, { id: "room_12", name: "Salma" })).toBe("again");
        expect(field.querySelectorAll(".mention-chip")).toHaveLength(1);
        expect(readComposer(field.innerHTML).words).toBe("@Salma and @Salma ");
    });
});

describe("asking a bot again after it did not read a line", () => {
    it("turns the bot's name inside the sentence into the mention", () => {
        expect(askAgainWords("what about a logo Salma?", "Salma")).toBe("what about a logo @Salma?");
        expect(askAgainWords("salma what about a logo", "Salma")).toBe("@Salma what about a logo");
    });

    it("puts the mention first when the line never said the name", () => {
        expect(askAgainWords("make it more modern", "Salma")).toBe("@Salma make it more modern");
    });

    it("leaves a line that already mentions it, and does not take part of a longer word for the name", () => {
        expect(askAgainWords("@Salma logo?", "Salma")).toBe("@Salma logo?");
        expect(askAgainWords("Salmawi logo", "Salma")).toBe("@Salma Salmawi logo");
    });

    it("writes a name with markup as words", () => {
        expect(askAgainWords("hi", "A<B")).toBe("@A&lt;B hi");
    });
});

describe("the tip's button", () => {
    it("puts the chip in an empty box, and after what is typed in a box with words", () => {
        const salmaChip = mentionChipHtml({ id: "room_12", name: "Salma" });
        expect(withMentionAdded("", { id: "room_12", name: "Salma" })).toBe(`${salmaChip}&nbsp;`);
        expect(withMentionAdded("<br>", { id: "room_12", name: "Salma" })).toBe(`${salmaChip}&nbsp;`);
        expect(withMentionAdded("make it modern", { id: "room_12", name: "Salma" })).toBe(
            `make it modern&nbsp;${salmaChip}&nbsp;`
        );
    });

    it("does not put the same person in twice", () => {
        const once = withMentionAdded("hi", { id: "room_12", name: "Salma" });
        expect(withMentionAdded(once, { id: "room_12", name: "Salma" })).toBe(once);
    });
});

describe("the keys of the @ list", () => {
    const open = { count: 3, active: 0 };

    it("moves the highlight with the arrows and wraps round", () => {
        expect(mentionKeyAction("ArrowDown", open)).toEqual({ kind: "move", active: 1 });
        expect(mentionKeyAction("ArrowDown", { count: 3, active: 2 })).toEqual({ kind: "move", active: 0 });
        expect(mentionKeyAction("ArrowUp", open)).toEqual({ kind: "move", active: 2 });
    });

    it("picks the highlighted row with Enter or Tab", () => {
        expect(mentionKeyAction("Enter", open)).toEqual({ kind: "pick" });
        expect(mentionKeyAction("Tab", open)).toEqual({ kind: "pick" });
    });

    it("closes the list with Esc", () => {
        expect(mentionKeyAction("Escape", open)).toEqual({ kind: "close" });
    });

    it("leaves Shift+Enter (a new line), Shift+Tab, letters and a composing keyboard alone", () => {
        expect(mentionKeyAction("Enter", { ...open, shift: true })).toBeUndefined();
        expect(mentionKeyAction("Tab", { ...open, shift: true })).toBeUndefined();
        expect(mentionKeyAction("a", open)).toBeUndefined();
        expect(mentionKeyAction("Enter", { ...open, composing: true })).toBeUndefined();
        expect(mentionKeyAction("Enter", { count: 0, active: 0 })).toBeUndefined();
    });
});

describe("a chip in Arabic text", () => {
    it("is written left to right, inside right-to-left words, in the box and in a message", () => {
        expect(mentionChipHtml({ id: "u1", name: "Salma" })).toContain('dir="ltr"');
        const shown = chipsInHtml("مرحبا @Salma كيف الحال", [{ id: "u1", name: "Salma", me: false }]);
        expect(shown).toContain('<span class="mention-chip" dir="ltr">@Salma</span>');
        expect(shown.startsWith("مرحبا ")).toBe(true);
    });
});

describe("words that are not cleaned yet", () => {
    it("are read in an inert template, so nothing in them loads or runs while the chips are made", () => {
        const created = vi.spyOn(document, "createElement");
        const html = '<img src=x onerror="window.pwned = 1"> hi @Khalid <a href="x">@Khalid</a>';
        const shown = chipsInHtml(html, [{ id: "u1", name: "Khalid", me: false }]);
        expect(shown).toContain('<span class="mention-chip" dir="ltr">@Khalid</span>');
        // The words stay as they were (the chat cleans them next), and no live element was made from them
        expect(shown).toContain("<img");
        expect(created.mock.calls.map(([tag]) => tag)).not.toContain("div");
        expect(created.mock.calls.map(([tag]) => tag)).toContain("template");
        expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
        created.mockClear();
        readComposer(`<img src=x onerror="window.pwned = 1">${mentionChipHtml({ id: "u1", name: "Khalid" })}`);
        expect(created.mock.calls.map(([tag]) => tag)).not.toContain("div");
        created.mockRestore();
    });
});

describe("a big room", () => {
    it("draws no more rows than the limit, for a bare @ and for a letter", () => {
        const crowd: MentionCandidate[] = Array.from({ length: 300 }, (_, index) => ({
            id: `u${index}`,
            name: `Sam ${index}`,
            isBot: false,
        }));
        expect(filterCandidates(crowd, "")).toHaveLength(MAX_LIST_ROWS);
        expect(filterCandidates(crowd, "s")).toHaveLength(MAX_LIST_ROWS);
        expect(filterCandidates(crowd, "sam 299").map((c) => c.id)).toEqual(["u299"]);
    });
});

describe("a muted chat", () => {
    it("lets a sender's mention through once in a while, not for every line", () => {
        const limiter = new MentionAlertLimiter(60_000);
        expect(limiter.allow("@sara", 1000)).toBe(true);
        expect(limiter.allow("@sara", 2000)).toBe(false);
        expect(limiter.allow("@omar", 2000)).toBe(true);
        expect(limiter.allow("@sara", 61_001)).toBe(true);
    });
});

describe("a person named like a bot", () => {
    it("is told apart from the bot in the list", () => {
        const bot: MentionCandidate = { id: "b", name: "Salma", isBot: true };
        const twin: MentionCandidate = { id: "p", name: "salma", isBot: false };
        const other: MentionCandidate = { id: "o", name: "Omar", isBot: false };
        expect(lookalikeOfBot(twin, [bot, twin, other])).toBe(true);
        expect(lookalikeOfBot(other, [bot, twin, other])).toBe(false);
        expect(lookalikeOfBot(bot, [bot, twin, other])).toBe(false);
    });

    it("is told apart even when the name hides a zero-width character or a drawn-alike letter", () => {
        const bot: MentionCandidate = { id: "b", name: "Salma", isBot: true };
        const hidden: MentionCandidate = { id: "p1", name: "Sal\u200Bma", isBot: false };
        const cyrillic: MentionCandidate = { id: "p2", name: "S\u0430lma", isBot: false };
        const spaced: MentionCandidate = { id: "p3", name: "Sal ma", isBot: false };
        for (const person of [hidden, cyrillic, spaced]) expect(lookalikeOfBot(person, [bot, person])).toBe(true);
        const capitalI: MentionCandidate = { id: "p4", name: "SaIma", isBot: false };
        const fullwidth: MentionCandidate = { id: "p5", name: "Ｓａｌｍａ", isBot: false };
        const zeroBot: MentionCandidate = { id: "b2", name: "R0bo", isBot: true };
        const letterO: MentionCandidate = { id: "p6", name: "Robo", isBot: false };
        for (const person of [capitalI, fullwidth]) expect(lookalikeOfBot(person, [bot, person])).toBe(true);
        expect(lookalikeOfBot(letterO, [zeroBot, letterO])).toBe(true);
    });
});

describe("mentioned names that hold Markdown", () => {
    const people = (name: string) => shownMentions([{ id: "room_3", name }], undefined);
    const drawn = (name: string) => {
        const { words } = readComposer(`hi ${mentionChipHtml({ id: "room_3", name })}&nbsp;ok`);
        const mentions = people(name);
        return chipsInHtml(
            new Marked({ breaks: true }).parse(protectMentionNames(words, mentions)) as string,
            mentions
        );
    };

    it("makes the name literal, so the chip can find it, and leaves code alone", () => {
        const mentions = people("**Sara**");
        expect(protectMentionNames("hi @**Sara** ok", mentions)).toBe("hi @\\*\\*Sara\\*\\* ok");
        expect(protectMentionNames("`@**Sara**` and @**Sara**", mentions)).toBe("`@**Sara**` and @\\*\\*Sara\\*\\*");
    });

    it("changes nothing for names with no Markdown, or without mentions", () => {
        expect(protectMentionNames("hi @Sara", people("Sara"))).toBe("hi @Sara");
        expect(protectMentionNames("hi @**Sara**", [])).toBe("hi @**Sara**");
    });

    it("draws a chip for a name made of backticks, the way the box writes it", () => {
        expect(drawn("`Sara`")).toContain('<span class="mention-chip" dir="ltr">@`Sara`</span>');
        expect(drawn("**Sara**")).toContain("@**Sara**</span>");
    });

    it("finds a name with & < > in the way the box writes it, and keeps its entities", () => {
        expect(drawn("**A&B**")).toContain("@**A&amp;B**</span>");
        expect(drawn("A&B")).toContain("@A&amp;B</span>");
        expect(drawn("*A<B>*")).toContain("@*A&lt;B&gt;*</span>");
    });

    it("still leaves a real code span alone", () => {
        const mentions = people("**Sara**");
        expect(protectMentionNames("see `x` and `@**Sara**`", mentions)).toBe("see `x` and `@**Sara**`");
    });
});

describe("a message that already mentions as many people as it can", () => {
    function crowd(count: number): string {
        return Array.from({ length: count }, (_, index) =>
            mentionChipHtml({ id: `room_${index}`, name: `P${index}` })
        ).join("&nbsp;");
    }

    it("stops at 20 nearby without changing the words or using up the group allowance", () => {
        const box = document.createElement("div");
        const extra = { id: "room_999", name: "Brick" };
        box.innerHTML = crowd(20);
        expect(mentionLimitReached(box, extra.id, MAX_NEARBY_MENTIONS)).toBe(true);
        expect(mentionLimitReached(box, extra.id)).toBe(false);
        expect(withMentionAdded(box.innerHTML, extra, MAX_NEARBY_MENTIONS)).toBe(box.innerHTML);
        const nearby = readComposer(crowd(21), MAX_NEARBY_MENTIONS);
        const group = readComposer(crowd(21));
        expect(nearby.mentions).toHaveLength(20);
        expect(group.mentions).toHaveLength(21);
        expect(nearby.words).toEqual(group.words);
    });

    it("keeps what was typed when one more person is picked", () => {
        const box = document.createElement("div");
        document.body.append(box);
        box.innerHTML = `${crowd(MAX_MENTIONS)}&nbsp;@sa`;
        const text = box.lastChild as Text;
        const range = document.createRange();
        range.setStart(text, text.data.length);
        range.collapse(true);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        const active = activeMention(box)!;
        const before = box.innerHTML;
        expect(insertMention(box, active, { id: "room_999", name: "Salma" })).toBe("limit");
        expect(box.innerHTML).toBe(before);
        box.remove();
    });

    it("says the limit is reached for someone new, not for someone already in the box", () => {
        const box = document.createElement("div");
        box.innerHTML = crowd(MAX_MENTIONS);
        expect(mentionLimitReached(box, "room_999")).toBe(true);
        expect(mentionLimitReached(box, "room_3")).toBe(false);
        box.innerHTML = crowd(MAX_MENTIONS - 1);
        expect(mentionLimitReached(box, "room_999")).toBe(false);
    });

    it("does not add a chip from the tip button either", () => {
        const full = crowd(MAX_MENTIONS);
        expect(withMentionAdded(full, { id: "room_999", name: "Salma" })).toBe(full);
        expect(withMentionAdded(crowd(MAX_MENTIONS - 1), { id: "room_999", name: "Salma" })).toContain("room_999");
    });
});
