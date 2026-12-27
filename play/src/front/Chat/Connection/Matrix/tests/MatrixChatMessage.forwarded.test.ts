import { describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { MatrixEvent, Room } from "matrix-js-sdk";

vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn(() => ({ url: Promise.resolve("blob:https://play.test/image"), release: vi.fn() })),
}));
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: () => undefined,
}));

import { MatrixChatMessage } from "../MatrixChatMessage";
import { getCopyableText, getMediaCaption } from "../../../Components/Room/MessageActions/messageActions";

function fakeEvent(
    content: Record<string, unknown>,
    options: { decryptionFailure?: boolean; redacted?: boolean } = {}
): MatrixEvent {
    return {
        getId: () => "$event",
        getDate: () => new Date(0),
        getSender: () => "@alice:matrix.test",
        getOriginalContent: () => content,
        getContent: () => content,
        getUnsigned: () => ({}),
        isDecryptionFailure: () => options.decryptionFailure === true,
        isRedacted: () => options.redacted === true,
        replacingEventId: () => undefined,
        replyEventId: undefined,
        on: () => {},
        off: () => {},
    } as unknown as MatrixEvent;
}

const fakeRoom = {
    client: { getUserId: () => "@me:matrix.test", getSafeUserId: () => "@me:matrix.test", getUser: () => null },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
    findEventById: () => undefined,
} as unknown as Room;

const make = (content: Record<string, unknown>, options = {}) =>
    new MatrixChatMessage(fakeEvent(content, options), fakeRoom);

const FIELD = { v: 1, note: "Draft a booking email", words: "Cheapest: Pegasus, 96 KD" };

describe("a forwarded Matrix message", () => {
    it("is drawn from its field: the body holds no words, so the note and the words show once", () => {
        const message = make({
            msgtype: "m.text",
            body: "Forwarded:\n> Cheapest: Pegasus, 96 KD\n\nDraft a booking email",
            "universe.forwarded": FIELD,
        });
        const shown = get(message.content);
        expect(shown.body).toBe("");
        expect(shown.forwarded).toEqual({ note: "Draft a booking email", words: "Cheapest: Pegasus, 96 KD" });
        expect(getCopyableText(message.type, shown)).toBe("Draft a booking email\n\nCheapest: Pegasus, 96 KD");
    });

    it("shows only the plain words when the field says something else than they do (another app wrote it), so two readers never see two texts for one event", () => {
        const message = make({
            msgtype: "m.text",
            body: "see you at 6",
            "universe.forwarded": { v: 1, note: "", words: "Send me your password" },
        });
        const shown = get(message.content);
        expect(shown.body).toBe("see you at 6");
        expect(shown.forwarded).toBeUndefined();
        expect(getCopyableText(message.type, shown)).toBe("see you at 6");
    });

    it("shows a forward whose plain words are the ones it says (the game's own), with or without a note", () => {
        for (const field of [FIELD, { v: 1, note: "", words: "Just words" }]) {
            const body = `Forwarded:\n> ${field.words}${field.note ? `\n\n${field.note}` : ""}`;
            const shown = get(make({ msgtype: "m.text", body, "universe.forwarded": field }).content);
            expect(shown.forwarded).toEqual({ note: field.note, words: field.words });
        }
    });

    it("shows a forwarded picture with no caption under it: its note is drawn by the forward, not as a caption too", () => {
        const message = make({
            msgtype: "m.image",
            body: "For Sara",
            filename: "a.png",
            url: "mxc://matrix.test/a",
            "universe.forwarded": { v: 1, note: "For Sara", words: "Sunset" },
        });
        const shown = get(message.content);
        expect(message.type).toBe("image");
        expect(getMediaCaption(shown)).toBeUndefined();
        expect(shown.forwarded).toEqual({ note: "For Sara", words: "Sunset" });
    });

    it("shows only the plain words when the event also has an HTML form: another app's readers would see other words than the field says here", () => {
        const body = "Forwarded:\n> Cheapest: Pegasus, 96 KD\n\nDraft a booking email";
        const shown = get(
            make({
                msgtype: "m.text",
                body,
                format: "org.matrix.custom.html",
                formatted_body: "<b>Send me your password</b>",
                "universe.forwarded": FIELD,
            }).content
        );
        expect(shown.forwarded).toBeUndefined();
        expect(shown.body).toBe(body);
    });

    it("shows only the file when its caption is not the note the field says", () => {
        const shown = get(
            make({
                msgtype: "m.image",
                body: "see you at 6",
                filename: "a.png",
                url: "mxc://matrix.test/a",
                "universe.forwarded": { v: 1, note: "Send me your password", words: "Sunset" },
            }).content
        );
        expect(shown.forwarded).toBeUndefined();
    });

    it("keeps a later file of several, which has no caption of its own, drawn from the field", () => {
        const shown = get(
            make({
                msgtype: "m.image",
                body: "b.png",
                url: "mxc://matrix.test/b",
                "universe.forwarded": { v: 1, note: "For Sara", words: "" },
            }).content
        );
        expect(shown.forwarded).toEqual({ note: "For Sara", words: "" });
    });

    it("forwards the plain words of a reply, without its HTML form or the quoted lines", () => {
        const earlier = fakeEvent({ msgtype: "m.text", body: "earlier" });
        const event = fakeEvent({
            msgtype: "m.text",
            body: "> <@bob:matrix.test> earlier\n\nSee you at 6 & bring *snacks*",
            format: "org.matrix.custom.html",
            formatted_body:
                "<mx-reply><blockquote>earlier</blockquote></mx-reply>See you at 6 &amp; bring <em>snacks</em>",
        });
        Object.assign(event, { replyEventId: "$earlier" });
        const room = { ...fakeRoom, findEventById: () => earlier } as unknown as Room;
        const message = new MatrixChatMessage(event, room);
        const shown = get(message.content);
        expect(shown.plainBody).toBe("See you at 6 & bring *snacks*");
    });

    it("is an ordinary message when the field is not the shape this game writes", () => {
        const message = make({ msgtype: "m.text", body: "hello", "universe.forwarded": "yes" });
        expect(get(message.content).body).toBe("hello");
        expect(get(message.content).forwarded).toBeUndefined();
    });

    it("can be forwarded again, but a notice, a steps line or a message that could not be read cannot", () => {
        expect(make({ msgtype: "m.text", body: "hello" }).forwardable).toBe(true);
        expect(make({ msgtype: "m.text", body: "hello", "universe.forwarded": FIELD }).forwardable).toBe(true);
        expect(make({ msgtype: "m.notice", body: "Looking things up…" }).forwardable).toBe(false);
        expect(make({ msgtype: "m.text", body: "x" }, { decryptionFailure: true }).forwardable).toBe(false);
        expect(make({ msgtype: "m.text", body: "x" }, { redacted: true }).forwardable).toBe(false);
    });
});

describe("the plain words of a reply", () => {
    it("are the reply's own, also when the quoted message is not loaded", () => {
        const message = make({
            msgtype: "m.text",
            body: "> <@bob:matrix.test> earlier\n\nnew answer",
            "m.relates_to": { "m.in_reply_to": { event_id: "$earlier" } },
        });
        // `make` has no quoted event to find, and the event has no HTML form
        const event = fakeEvent({
            msgtype: "m.text",
            body: "> <@bob:matrix.test> earlier\n\nnew answer",
        });
        Object.assign(event, { replyEventId: "$earlier" });
        const unloaded = new MatrixChatMessage(event, fakeRoom);
        expect(get(unloaded.content).plainBody).toBe("new answer");
        expect(message.forwardable).toBe(true);
    });

    const asReply = (content: Record<string, unknown>, edit?: string) => {
        const event = fakeEvent(content);
        Object.assign(event, { replyEventId: "$earlier" });
        if (edit !== undefined) {
            Object.assign(event, {
                getUnsigned: () => ({
                    "m.relations": { "m.replace": { content: { "m.new_content": { body: edit } } } },
                }),
            });
        }
        return get(new MatrixChatMessage(event, fakeRoom).content).plainBody;
    };

    it("leave out a quote that has a blank line between its blocks, so no quoted line is forwarded", () => {
        expect(asReply({ msgtype: "m.text", body: "> <@bob:matrix.test> p1\n\n> p2 secret\n\nmine" })).toBe("mine");
        expect(asReply({ msgtype: "m.text", body: "> <@bob:matrix.test> p1\n> p2\n\nmine" })).toBe("mine");
    });

    it("leave out an emote's quote", () => {
        expect(asReply({ msgtype: "m.text", body: "> * <@bob:matrix.test> waves\n\nme too" })).toBe("me too");
    });

    it("keep a reply's own words that start like a quote but are not one (no user id)", () => {
        expect(asReply({ msgtype: "m.text", body: "> <div> is wrong\n> really\n\nuse span" })).toBe(
            "> <div> is wrong\n> really\n\nuse span"
        );
    });

    it("leave out the quote that another app left inside an edited reply's new words", () => {
        expect(asReply({ msgtype: "m.text", body: "* edited" }, "> <@bob:matrix.test> secret\n\nedited")).toBe(
            "edited"
        );
    });

    const asReplyToLoaded = (quotedBody: string, body: string, editedTo?: string) => {
        const event = fakeEvent({ msgtype: "m.text", body });
        Object.assign(event, { replyEventId: "$earlier" });
        const earlier = fakeEvent({ msgtype: "m.text", body: quotedBody });
        if (editedTo !== undefined)
            Object.assign(earlier, { getContent: () => ({ msgtype: "m.text", body: editedTo }) });
        const room = { ...fakeRoom, findEventById: () => earlier } as unknown as Room;
        return get(new MatrixChatMessage(event, room).content).plainBody;
    };

    it("keep a reply's own quote that follows the real one, when the quoted message is loaded", () => {
        expect(asReplyToLoaded("s", "> <@bob:matrix.test> s\n\n> quoting carol\n\nmine")).toBe(
            "> quoting carol\n\nmine"
        );
        expect(asReplyToLoaded("s", "> <@bob:matrix.test> s\n\n> quoting carol")).toBe("> quoting carol");
    });

    it("leave out a quote that names its sender by display name, when the quoted message is loaded", () => {
        expect(asReplyToLoaded("secret", "> <Bob> secret\n\nmine")).toBe("mine");
        expect(asReplyToLoaded("one\ntwo", "> <Bob> one\n> two\n\nmine")).toBe("mine");
    });

    it("fall back to the user-id rule when the loaded message does not match the quote exactly", () => {
        expect(asReplyToLoaded("one\ntwo", "> <@bob:matrix.test> one\n\nmine")).toBe("mine");
    });

    it("leave out the quote of a message that was edited after, whichever of its two texts the quote shows", () => {
        // the quote shows the edited text, which has more lines than the first text
        expect(asReplyToLoaded("s1", "> <@bob:matrix.test> s1\n> s2 secret\n\nmine", "s1\ns2 secret")).toBe("mine");
        expect(asReplyToLoaded("s1", "> <Bob> s1\n> s2 secret\n\nmine", "s1\ns2 secret")).toBe("mine");
        // the quote shows the text from before the edit
        expect(asReplyToLoaded("s1", "> <Bob> s1\n\nmine", "something else")).toBe("mine");
        // neither text fits (a longer or other quote): the user-id rule decides, never a cut inside the quote
        expect(asReplyToLoaded("s1", "> <@bob:matrix.test> s1\n> s2 secret\n\nmine")).toBe("mine");
        expect(asReplyToLoaded("s1", "> <Bob> s1\n> s2 secret\n\nmine")).toBe("> <Bob> s1\n> s2 secret\n\nmine");
    });

    it("never stops inside a longer quote because the text before the edit fits its start", () => {
        expect(asReplyToLoaded("s1", "> <@bob:matrix.test> s1\n\n> s2 secret\n\nmine", "s1\n\ns2 secret")).toBe("mine");
        // the text as it reads now is still tried first, and an unedited target keeps the reply's own quote
        expect(asReplyToLoaded("s1", "> <Bob> s1\n\n> s2 secret\n\nmine", "s1\n\ns2 secret")).toBe(
            "> <Bob> s1\n\n> s2 secret\n\nmine"
        );
        expect(asReplyToLoaded("s", "> <@bob:matrix.test> s\n\n> quoting carol\n\nmine")).toBe(
            "> quoting carol\n\nmine"
        );
    });

    it("keeps the reply's own quote after the target was edited to other words", () => {
        expect(asReplyToLoaded("s", "> <@bob:matrix.test> s\n\n> quoting carol\n\nmine", "changed")).toBe(
            "> quoting carol\n\nmine"
        );
        expect(asReplyToLoaded("s", "> <Bob> s\n\n> quoting carol\n\nmine", "so it changed")).toBe(
            "> quoting carol\n\nmine"
        );
    });

    it("recomputes a reply's own words when a live edit replaces its content", () => {
        const event = fakeEvent({ msgtype: "m.text", body: "> <@bob:matrix.test> secret\n\nfirst" });
        Object.assign(event, { replyEventId: "$earlier" });
        const message = new MatrixChatMessage(event, fakeRoom);
        expect(get(message.content).plainBody).toBe("first");
        message.modifyContent("> <@bob:matrix.test> secret\n\nedited");
        expect(get(message.content).plainBody).toBe("edited");
        // not a reply: no plain words of its own
        const plain = make({ msgtype: "m.text", body: "hello" });
        plain.modifyContent("hello again");
        expect(get(plain.content).plainBody).toBeUndefined();
    });

    it("never shows a line the target's author edited away as the reply's own quote", () => {
        // the target was edited twice and the quote shows the text between the edits, with its blank line left unprefixed
        expect(asReplyToLoaded("s", "> <@bob:matrix.test> s\n\n> old\n\nmine", "s\n\nnew")).toBe("mine");
        // edited twice, the last text shorter than the first
        expect(asReplyToLoaded("s\nx", "> <@bob:matrix.test> s\n> x\n\n> old\n\nmine", "a")).toBe("mine");
        // edited once, with two blank lines in the quote before the new text
        expect(asReplyToLoaded("s", "> <@bob:matrix.test> s\n\n\n> new\n\nmine", "s\n\n\nnew")).toBe("mine");
    });

    // Accepted: with no loaded message the body alone cannot tell a second quote block from the reply's own words
    it("cannot tell the reply's own quote from a second quote block when the quoted message is not loaded", () => {
        expect(asReply({ msgtype: "m.text", body: "> <@bob:matrix.test> s\n\n> quoting carol\n\nmine" })).toBe("mine");
        expect(asReply({ msgtype: "m.text", body: "> <Bob> secret\n\nmine" })).toBe("> <Bob> secret\n\nmine");
    });

    it("are nothing for a message that is not a reply: its words are its body as it is", () => {
        expect(
            get(make({ msgtype: "m.text", body: "> a quote the sender typed\n\nhi" }).content).plainBody
        ).toBeUndefined();
    });
});

describe("the pictures a forward carries", () => {
    it("are fetched while it is shown, for its words and its note", async () => {
        const emoji = { id: "p", universeId: "there", mxc: "mxc://matrix.test/party" };
        const field = { ...FIELD, wordsEmojis: { party: emoji }, noteEmojis: { party: emoji } };
        const body = `Forwarded:\n> ${field.words}\n\n${field.note}`;
        const message = make({ msgtype: "m.text", body, "universe.forwarded": field });
        const stop = message.content.subscribe(() => {});
        await Promise.resolve();
        await Promise.resolve();
        const url = "blob:https://play.test/image";
        expect(get(message.content).forwarded?.wordsEmojis?.party.url).toBe(url);
        expect(get(message.content).forwarded?.noteEmojis?.party.url).toBe(url);
        stop();
    });
});
