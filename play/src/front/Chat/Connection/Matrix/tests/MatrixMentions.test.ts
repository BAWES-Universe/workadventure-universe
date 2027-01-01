import { describe, expect, it } from "vitest";
import { chipsInHtml } from "../../../Mentions/Mentions";
import { mentionContent, mentionsOfContent, mentionsUser, orderedByPills, pillHref } from "../MatrixMentions";

const NURA = { id: "@nura:matrix.test", name: "Núra" };
const KHALID = { id: "@khalid:matrix.test", name: "Khalid" };

describe("a group chat message that mentions people", () => {
    it("lists who was picked and puts a pill on each name, in the order they stand in the words", () => {
        const content = mentionContent("hi @Núra and @Khalid", [KHALID, NURA]);
        expect(content["m.mentions"].user_ids).toEqual([KHALID.id, NURA.id]);
        expect(content.format).toBe("org.matrix.custom.html");
        expect(content.formatted_body).toBe(
            `hi <a href="${pillHref(NURA.id)}">@Núra</a> and <a href="${pillHref(KHALID.id)}">@Khalid</a>`
        );
    });

    it("keeps the escaped text and turns the box's newlines into line breaks", () => {
        const content = mentionContent("a &amp; b\n@Khalid&nbsp;now", [KHALID]);
        expect(content.formatted_body).toBe(`a &amp; b<br><a href="${pillHref(KHALID.id)}">@Khalid</a>&nbsp;now`);
    });

    it("pills the first free @Name of each person: two with the same name get one pill each", () => {
        const twin = { id: "@twin:matrix.test", name: "Khalid" };
        const content = mentionContent("@Khalid @Khalid", [KHALID, twin]);
        expect(content.formatted_body).toBe(
            `<a href="${pillHref(KHALID.id)}">@Khalid</a> <a href="${pillHref(twin.id)}">@Khalid</a>`
        );
        expect(content["m.mentions"].user_ids).toEqual([KHALID.id, twin.id]);
    });

    it("pills a whole name only: a short name is not found inside a longer one", () => {
        const al = { id: "@al:matrix.test", name: "Al" };
        const content = mentionContent("@Alex hi @Al", [al]);
        expect(content.formatted_body).toBe(`@Alex hi <a href="${pillHref(al.id)}">@Al</a>`);
        expect(mentionContent("mail@Al", [al]).formatted_body).toBe("mail@Al");
    });

    it("adds the person replied to once, as Element does, and no one twice", () => {
        expect(mentionContent("ok", [], NURA.id)["m.mentions"].user_ids).toEqual([NURA.id]);
        expect(mentionContent("@Núra ok", [NURA], NURA.id)["m.mentions"].user_ids).toEqual([NURA.id]);
    });

    it("lists no more people than the limit", () => {
        const crowd = Array.from({ length: 140 }, (_, index) => ({ id: `@p${index}:matrix.test`, name: `P${index}` }));
        expect(mentionContent("hi", crowd)["m.mentions"].user_ids).toHaveLength(100);
        const capped = mentionContent("@P99 @P100", crowd, NURA.id);
        expect(capped["m.mentions"].user_ids).toHaveLength(100);
        expect(capped.formatted_body).toBe(`<a href="${pillHref(crowd[99].id)}">@P99</a> @P100`);
    });
});

describe("a message read from the chat server", () => {
    const names: Record<string, string> = { [NURA.id]: "Núra", [KHALID.id]: "Khalid" };
    const nameOf = (id: string) => names[id];

    it("shows the people the event lists, and which one is the reader", () => {
        const content = { "m.mentions": { user_ids: [NURA.id, KHALID.id] } };
        expect(mentionsOfContent(content, nameOf, KHALID.id)).toEqual([
            { ...NURA, me: false },
            { ...KHALID, me: true },
        ]);
        expect(mentionsUser(content, KHALID.id)).toBe(true);
        expect(mentionsUser(content, "@other:matrix.test")).toBe(false);
    });

    it("ignores people the room does not know, and a list that is not a list", () => {
        expect(mentionsOfContent({ "m.mentions": { user_ids: ["@ghost:matrix.test"] } }, nameOf, KHALID.id)).toEqual(
            []
        );
        expect(mentionsOfContent({ "m.mentions": { user_ids: "nope" } }, nameOf, KHALID.id)).toEqual([]);
        expect(mentionsOfContent({}, nameOf, KHALID.id)).toEqual([]);
        expect(mentionsUser({}, KHALID.id)).toBe(false);
        expect(mentionsUser({ "m.mentions": { user_ids: [KHALID.id] } }, undefined)).toBe(false);
    });

    it("never takes a mention from the words: a name with no id in the list is only text", () => {
        expect(mentionsUser({ body: "@Khalid" }, KHALID.id)).toBe(false);
    });

    it("draws a pill as a chip, once, and the reader's chip is marked", () => {
        const html = `hi <a href="${pillHref(KHALID.id)}">@Khalid</a>`;
        const chipped = chipsInHtml(html, [{ ...KHALID, me: true }]);
        expect(chipped).toContain('class="mention-chip mention-chip-me"');
        expect(chipped.match(/mention-chip/g)?.length).toBe(2); // the class names of one chip
        expect(chipped).not.toContain("<a ");
    });

    it("leaves a link to someone who is not listed alone", () => {
        const html = `<a href="${pillHref("@other:matrix.test")}">@Other</a>`;
        expect(
            chipsInHtml(
                html,
                [KHALID].map((m) => ({ ...m, me: false }))
            )
        ).toBe(html);
    });
});

describe("telling same-named people apart by their pills", () => {
    const first = { id: "@a:matrix.test", name: "Sara", me: false };
    const second = { id: "@b:matrix.test", name: "Sara", me: true };
    const third = { id: "@c:matrix.test", name: "Omar", me: false };

    it("puts the people in the order their pills stand, and anyone with no pill last", () => {
        const html = `<a href="${pillHref(second.id)}">@Sara</a> and <a href='${pillHref(first.id)}'>@Sara</a>`;
        expect(orderedByPills(html, [first, third, second])).toEqual([second, first, third]);
    });

    it("keeps the list as it is when no pill names anyone", () => {
        expect(orderedByPills("hi @Sara", [first, second])).toEqual([first, second]);
        expect(orderedByPills('<a href="https://x.test/">x</a>', [first, second])).toEqual([first, second]);
    });

    it("ignores a pill link that is only spelled out in code", () => {
        const html = `<code>href="${pillHref(second.id)}"</code> <a href="${pillHref(
            first.id
        )}">@Sara</a><a href="${pillHref(second.id)}">@Sara</a>`;
        expect(orderedByPills(html, [second, first])).toEqual([first, second]);
    });

    it("finds a renamed person's old words by their pill, and draws the name the room knows", () => {
        const renamed = { id: "@a:matrix.test", name: "New", me: false };
        const ordered = orderedByPills(`<a href="${pillHref(renamed.id)}">@Old</a> hi`, [renamed]);
        expect(ordered).toEqual([{ ...renamed, aka: "Old" }]);
        expect(chipsInHtml("<p>@Old hi</p>", ordered)).toBe(
            '<p><span class="mention-chip" dir="ltr">@New</span> hi</p>'
        );
    });

    it("never draws a chip for a name only the pill's label gave (a pill labelled as someone else)", () => {
        const mallory = { id: "@m:matrix.test", name: "Mallory", me: false };
        const html = `<a href="${pillHref(mallory.id)}">@Khalid</a> hi`;
        const ordered = orderedByPills(html, [mallory]);
        expect(chipsInHtml(html, ordered)).toBe('<span class="mention-chip" dir="ltr">@Mallory</span> hi');
        // The words that said Khalid are shown as the person actually mentioned, so no chip ever names someone who was not
        expect(chipsInHtml("<p>@Khalid hi</p>", ordered)).toBe(
            '<p><span class="mention-chip" dir="ltr">@Mallory</span> hi</p>'
        );
        expect(ordered[0].name).toBe("Mallory");
    });

    it("ignores a very long label", () => {
        const person = { id: "@a:matrix.test", name: "Sara", me: false };
        const label = "x".repeat(5000);
        const ordered = orderedByPills(`<a href="${pillHref(person.id)}">@${label}</a>`, [person]);
        expect(ordered).toEqual([person]);
    });

    it("lights the reader's own chip wherever it stands", () => {
        const ordered = orderedByPills(
            `<a href="${pillHref(first.id)}">@Sara</a><a href="${pillHref(second.id)}">@Sara</a>`,
            [second, first]
        );
        const html = chipsInHtml("<p>@Sara and @Sara</p>", ordered);
        expect(html).toBe(
            '<p><span class="mention-chip" dir="ltr">@Sara</span> and <span class="mention-chip mention-chip-me" dir="ltr">@Sara</span></p>'
        );
    });
});
