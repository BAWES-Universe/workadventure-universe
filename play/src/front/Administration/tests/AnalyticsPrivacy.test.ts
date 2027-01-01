import { describe, expect, it } from "vitest";
import {
    isEmailIdentity,
    isSafeAnalyticsId,
    keepPrivate,
    maskedNetworkRequest,
    maskedReplayAddress,
    withoutQueryOrHash,
} from "../AnalyticsPrivacy";

describe("isSafeAnalyticsId", () => {
    it("accepts Orbit's id and refuses an email, which is also the game's uuid for somebody signed in", () => {
        expect(isSafeAnalyticsId("3f0c9d2e-8a41-4b6a-9d55-0c1e7a2b4f10")).toBe(true);
        expect(isSafeAnalyticsId("sara@example.test")).toBe(false);
        expect(isSafeAnalyticsId("")).toBe(false);
        expect(isSafeAnalyticsId(null)).toBe(false);
        expect(isSafeAnalyticsId(undefined)).toBe(false);
    });
});

describe("withoutQueryOrHash", () => {
    it("keeps where, drops the sign-in code, the token and the hash", () => {
        expect(withoutQueryOrHash("https://play.test/@/uni/world/room?code=abc&token=t#chatRoomId=!r:matrix")).toBe(
            "https://play.test/@/uni/world/room"
        );
    });

    it("blanks an email in the path, in events and in replays alike", () => {
        expect(withoutQueryOrHash("https://a.test/invite/sara@example.test?x=1")).toBe("https://a.test/invite/[email]");
        expect(
            keepPrivate({ properties: { $current_url: "https://a.test/u/sara@example.test/room#h" } })?.properties
                ?.$current_url
        ).toBe("https://a.test/u/[email]/room");
        expect(maskedNetworkRequest({ name: "https://a.test/api/sara@example.test?x=1" }).name).toBe(
            "https://a.test/api/[email]"
        );
    });

    it("blanks an email that is percent-encoded in the path, once or twice over, and keeps the rest of the path", () => {
        expect(withoutQueryOrHash("https://a.test/invite/sara%40example.test?x=1")).toBe(
            "https://a.test/invite/[email]"
        );
        expect(withoutQueryOrHash("https://a.test/invite/Sara%2540Example.test/room")).toBe(
            "https://a.test/invite/[email]/room"
        );
        expect(withoutQueryOrHash("https://a.test/u/sara%2Bnote%40example.test")).toBe("https://a.test/u/[email]");
        expect(
            keepPrivate({ properties: { $current_url: "https://a.test/invite/sara%40example.test#h" } })?.properties
                ?.$current_url
        ).toBe("https://a.test/invite/[email]");
        // Not an email: kept as it was, escapes and all
        expect(withoutQueryOrHash("https://a.test/%C3%A9t%C3%A9/room%20one")).toBe(
            "https://a.test/%C3%A9t%C3%A9/room%20one"
        );
    });

    it("blanks an email however many times its @ is encoded, including the last round that is read", () => {
        for (let times = 1; times <= 8; times++) {
            let at = "@";
            for (let i = 0; i < times; i++) at = encodeURIComponent(at);
            expect(withoutQueryOrHash(`https://a.test/invite/sara${at}example.test/room`), `${times}x`).toBe(
                "https://a.test/invite/[email]/room"
            );
        }
        // Deeper than it is read: a piece still holding an escape after the rounds is not trusted either
        expect(withoutQueryOrHash("https://a.test/invite/sara%252525252525252540example.test")).toBe(
            "https://a.test/invite/[email]"
        );
    });

    it("returns what is not an address as it was", () => {
        expect(withoutQueryOrHash("not an address")).toBe("not an address");
    });
});

describe("keepPrivate", () => {
    it("cleans every address PostHog adds and removes an email or uuid property", () => {
        const event = keepPrivate({
            properties: {
                $current_url: "https://play.test/@/uni/world/room?token=secret#x",
                $referrer: "https://login.test/cb?code=1",
                email: "sara@example.test",
                uuid: "sara@example.test",
                roomId: "/@/uni/world/room",
            },
            $set: { wa: true, email: "sara@example.test" },
            $set_once: { $initial_current_url: "https://play.test/@/uni/world/room?invite=1" },
        });
        expect(event?.properties).toEqual({
            $current_url: "https://play.test/@/uni/world/room",
            $referrer: "https://login.test/cb",
            roomId: "/@/uni/world/room",
        });
        expect(event?.$set).toEqual({ wa: true });
        expect(event?.$set_once).toEqual({ $initial_current_url: "https://play.test/@/uni/world/room" });
    });

    it("blanks an email that slipped into some other property", () => {
        const event = keepPrivate({ properties: { source: "from sara@example.test today", plain: "hello" } });
        expect(event?.properties).toEqual({ source: "from [email] today", plain: "hello" });
    });

    it("never edits who an event is from, and does not send an event from an email id", () => {
        const fine = keepPrivate({ properties: { distinct_id: "orbit-id-1", $user_id: "orbit-id-1" } });
        expect(fine?.properties).toEqual({ distinct_id: "orbit-id-1", $user_id: "orbit-id-1" });
        expect(keepPrivate({ properties: { distinct_id: "sara@example.test" } })).toBeNull();
        expect(keepPrivate({ properties: { distinct_id: "anon", $anon_distinct_id: "sara@example.test" } })).toBeNull();
    });

    it("cleans what is nested in an event, such as $set inside its properties", () => {
        const cleaned = keepPrivate({
            properties: {
                distinct_id: "orbit-1",
                $set: { email: "sara@example.test", note: "write to sara@example.test" },
                $set_once: { $initial_current_url: "https://a.test/b?code=1" },
                list: ["sara@example.test", { email: "x@example.test", name: "a@b.example" }],
            },
        });
        expect(cleaned?.properties).toEqual({
            distinct_id: "orbit-1",
            $set: { note: "write to [email]" },
            $set_once: { $initial_current_url: "https://a.test/b" },
            list: ["[email]", { name: "[email]" }],
        });
    });

    it("cleans where a click on a link went, and the addresses an autocaptured element carries", () => {
        const cleaned = keepPrivate({
            properties: {
                $external_click_url: "https://external.test/join?invite=canary",
                $elements: [
                    {
                        tag_name: "a",
                        text: "x",
                        attr__href: "https://external.test/join?invite=canary",
                        href: "https://x.test/?t=canary",
                    },
                ],
                $elements_chain:
                    'a:attr__href="https://external.test/join?invite=canary"nth-child="1";div:attr__class="b"',
            },
        });
        expect(cleaned?.properties?.$external_click_url).toBe("https://external.test/join");
        expect(JSON.stringify(cleaned)).not.toContain("canary");
        expect(cleaned?.properties?.$elements).toEqual([{ tag_name: "a", text: "x" }]);
    });

    it("cleans an address in any property, such as the ones PostHog adds for a session, and in lists", () => {
        const event = keepPrivate({
            properties: {
                $session_entry_url: "https://play.test/@/uni/room?token=secret#chat=!x",
                $session_entry_referrer: "https://other.test/join?invite=canary",
                visited: ["https://play.test/@/uni/a?x=1", "plain text"],
                note: "see https://play.test/@/uni/room?token=secret for details",
            },
        });
        expect(event?.properties?.$session_entry_url).toBe("https://play.test/@/uni/room");
        expect(event?.properties?.$session_entry_referrer).toBe("https://other.test/join");
        expect(event?.properties?.visited).toEqual(["https://play.test/@/uni/a", "plain text"]);
        // A sentence that holds an address is not an address: only emails are blanked in it
        expect(event?.properties?.note).toBe("see https://play.test/@/uni/room?token=secret for details");
    });

    it("leaves the replay recording whole, however deep the page nests, and still cleans the rest of that event", () => {
        let node: Record<string, unknown> = { tagName: "span", text: "*****" };
        for (let level = 0; level < 20; level++) node = { tagName: "div", childNodes: [node] };
        const event = keepPrivate({
            properties: {
                $current_url: "https://play.test/@/uni/room?token=secret#chat=!x",
                $snapshot_data: [{ type: 2, data: { node } }],
            },
        });
        expect(event?.properties?.$current_url).toBe("https://play.test/@/uni/room");
        expect(event?.properties?.$snapshot_data).toEqual([{ type: 2, data: { node } }]);
    });

    it("blanks an email in the path of a relative address in the replay, encoded once or many times, and keeps the rest of the path", () => {
        const node = {
            tagName: "a",
            attributes: {
                href: "/invite/sara%40example.test?token=secret",
                src: "/files/sara%2540example.test/avatar.png#x",
                action: "/u/sara%25252540example.test/room?y=1",
                "data-href": "/plain/room?z=2",
            },
        };
        const event = keepPrivate({ properties: { $snapshot_data: [{ type: 2, data: { node } }] } });
        const attributes = (
            event?.properties?.$snapshot_data as Array<{ data: { node: { attributes: Record<string, string> } } }>
        )[0].data.node.attributes;
        expect(attributes).toEqual({
            href: "/invite/[email]",
            src: "/files/[email]/avatar.png",
            action: "/u/[email]/room",
            "data-href": "/plain/room",
        });
        expect(JSON.stringify(attributes)).not.toMatch(/sara|secret/);
    });

    it("cleans the attributes of the replay's elements, however deep, and keeps the rest of the recording", () => {
        let node: Record<string, unknown> = {
            tagName: "a",
            attributes: {
                href: "https://play.test/invite?token=secret&email=sara@example.test",
                "data-invite-token": "abc123",
                "data-owner": "sara@example.test",
                class: "link",
            },
        };
        for (let level = 0; level < 40; level++) {
            node = {
                tagName: "div",
                attributes: level === 0 ? { src: "/join?code=zzz#room", title: "plain" } : {},
                childNodes: [node],
            };
        }
        const event = keepPrivate({ properties: { $snapshot_data: [{ type: 2, data: { node } }] } });
        const text = JSON.stringify(event?.properties?.$snapshot_data);
        expect(text).not.toContain("secret");
        expect(text).not.toContain("abc123");
        expect(text).not.toContain("sara@example.test");
        expect(text).not.toContain("code=zzz");
        expect(text).not.toContain("#room");
        expect(text).toContain("https://play.test/invite");
        expect(text).toContain('"/join"');
        expect(text).toContain('"title":"plain"');
        expect(text).toContain('"class":"link"');
        expect(text).toContain("[removed]");
    });

    it("keeps a comma inside a srcset address as part of that address: nothing after it is left unredacted", () => {
        const node = {
            tagName: "img",
            attributes: {
                srcset: "https://a.test/image?t=1,secret-token 1x, /pics/b.png?sig=x,y-secret 2x,https://c.test/c.png#frag-secret 3x",
                "data-srcset": "/pics/d.png?k=1,secret2,/pics/e.png 1x",
            },
        };
        const event = keepPrivate({ properties: { $snapshot_data: [{ type: 2, data: { node } }] } });
        const text = JSON.stringify(event?.properties?.$snapshot_data);
        expect(text).not.toContain("secret");
        expect(text).not.toContain("frag");
        expect(text).toContain("https://a.test/image 1x, /pics/b.png 2x, https://c.test/c.png 3x");
        // No whitespace after the commas: it is all one address, so all of it is cleaned
        expect(text).toContain('"data-srcset":"/pics/d.png 1x"');
    });

    it("cuts the query and hash of the addresses in a replay's style, srcset and stylesheet text, and leaves an ordinary style alone", () => {
        const node = {
            tagName: "div",
            attributes: {
                style: 'background-image: url("https://a.test/image?token=abc123"); color: red',
                srcset: "https://a.test/image?token=abc123 1x, /local/image2.png?token=abc123#x 2x",
                "data-srcset": "https://a.test/image3?token=abc123 480w",
                class: "plain",
            },
            childNodes: [
                {
                    tagName: "style",
                    attributes: {
                        _cssText:
                            ".a { background: url(/pics/bg.png?token=abc123#frag) } .b { background: url('data:image/png;base64,AAAA') }",
                    },
                },
                { tagName: "span", attributes: { style: "color: red" } },
            ],
        };
        const event = keepPrivate({ properties: { $snapshot_data: [{ type: 2, data: { node } }] } });
        const text = JSON.stringify(event?.properties?.$snapshot_data);
        expect(text).not.toContain("token=abc123");
        expect(text).not.toContain("#frag");
        expect(text).toContain('url(\\"https://a.test/image\\")');
        expect(text).toContain("https://a.test/image 1x, /local/image2.png 2x");
        expect(text).toContain("https://a.test/image3 480w");
        expect(text).toContain("url(/pics/bg.png)");
        // A data address is no address to hide, and an ordinary style is as it was
        expect(text).toContain("data:image/png;base64,AAAA");
        expect(text).toContain('"style":"color: red"');
    });

    it("keeps an escaped bracket or quote inside a style's address, so nothing after it is left in the recording", () => {
        const node = {
            tagName: "style",
            attributes: {
                _cssText:
                    ".a { background: url(/pics/a\\)b.png?token=secret1) } .b { background: url(\"/pics/c\\\"d.png?token=secret2\") } .c { background: url('/pics/e\\')f.png?token=secret3') } .d { background: url(/pics/ok.png?token=secret4) }",
            },
        };
        const event = keepPrivate({ properties: { $snapshot_data: [{ type: 2, data: { node } }] } });
        const text = JSON.stringify(event?.properties?.$snapshot_data);
        expect(text).not.toContain("token=");
        expect(text).not.toContain("secret");
        expect(text).toContain("url(/pics/a\\\\)b.png)");
        expect(text).toContain("url(/pics/ok.png)");
    });

    it("keeps an escaped line break inside a quoted style address, so nothing after it is left in the recording", () => {
        const node = {
            tagName: "style",
            attributes: {
                _cssText:
                    ".a { background: url(\"/img/a\\\nb.png?token=secret1\") } .b { background: url('/img/c\\\r\nd.png?token=secret2') } .c { background: url(/img/ok.png?token=secret3) }",
            },
        };
        const event = keepPrivate({ properties: { $snapshot_data: [{ type: 2, data: { node } }] } });
        const text = JSON.stringify(event?.properties?.$snapshot_data);
        expect(text).not.toContain("token=");
        expect(text).not.toContain("secret");
        expect(text).toContain("url(/img/ok.png)");
    });

    it("does not send a replay recording too large to be checked whole", () => {
        const huge = { type: 2, data: { values: new Array<string>(500_001).fill("*") } };
        const event = keepPrivate({
            properties: { $current_url: "https://play.test/@/uni/room?x=1", $snapshot_data: [huge] },
        });
        expect(event?.properties).not.toHaveProperty("$snapshot_data");
        expect(event?.properties?.$current_url).toBe("https://play.test/@/uni/room");
    });

    it("lets a missing event through", () => {
        expect(keepPrivate(null)).toBeNull();
    });
});

describe("App measurement", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    it.each([
        `https://pusher.test/artifacts/${id}/render`,
        `/artifacts/${id}/open`,
        `artifacts/${id}/versions/2`,
        `https://files.test/artifacts/${id}/v2-random/index.html`,
        `https://orbit.test/a/${id}`,
        `/a/${id}`,
        `/af/${id}/1/index.html`,
        `https://play.test/path/%2Fa%2F${id}`,
    ])("omits the App address from requests, events and replays (%s)", (path) => {
        const address = `${path}?q=example#example`;
        expect(maskedNetworkRequest({ name: address }).name).toBe("[app]");
        expect(maskedReplayAddress({ url: address }).url).toBe("[app]");
        const event = keepPrivate({
            properties: {
                source: address,
                path: [address],
                $snapshot_data: [{ data: { src: address, name: address, style: `background: url('${address}')` } }],
            },
        });
        expect(event?.properties?.source).toBe("[app]");
        expect(JSON.stringify(event)).not.toContain(id);
    });

    it.each([
        `@/example/a/${id}`,
        `/@/example/af/${id}`,
        `@/artifacts/${id}/room`,
        `_/global/maps.test/a/${id}.tmj`,
        `~/a/${id}.wam`,
    ])("keeps a room whose names read like an App address (%s)", (room) => {
        const path = `/${room.replace(/^\//, "")}`;
        const address = `https://play.test${path}`;
        const event = keepPrivate({
            properties: { roomId: room, $pathname: path, $current_url: `${address}?secret`, seen: [address] },
        });
        expect(event?.properties).toEqual({ roomId: room, $pathname: path, $current_url: address, seen: [address] });
        expect(maskedReplayAddress({ url: `${address}#secret` }).url).toBe(address);
        expect(maskedNetworkRequest({ name: address }).name).toBe(address);
    });

    it.each([
        `/@/w/m%3Fopen=https%3A%2F%2Forbit.test%2Fa%2F${id}`,
        `/@/w/m,https://orbit.test/a/${id}`,
        `/@/w/m;/a/${id}`,
        `/@/w/m/extra/a/${id}`,
        `/_/global/orbit.test/a/${id}`,
        `/_/global/orbit.test/af/${id}/1/index.html`,
        `/_/global/orbit.test/af/${id}/1/data.json`,
        `/@/af/${"p".repeat(43)}/1`,
        `/@/w/af/${"p".repeat(43)}`,
    ])("omits an App address that only sits where a room's path would (%s)", (path) => {
        const address = `https://play.test${path}`;
        expect(maskedReplayAddress({ url: address }).url).toBe("[app]");
        expect(maskedNetworkRequest({ name: address }).name).toBe("[app]");
        const sent = JSON.stringify(keepPrivate({ properties: { roomId: path.slice(1), source: address } }));
        expect(sent).not.toContain(id);
        expect(sent).not.toContain("p".repeat(43));
    });

    it("still omits an App address carried after a room's path", () => {
        const carried = `https://play.test/@/example/map?open=https://orbit.test/a/${id}`;
        expect(maskedReplayAddress({ url: carried }).url).toBe("[app]");
        expect(JSON.stringify(keepPrivate({ properties: { source: carried } }))).not.toContain(id);
    });

    it("drops App keys and panel ids while keeping ordinary room details", () => {
        const label = `artifact-open-scope-${id}`;
        const event = keepPrivate({
            properties: {
                roomId: "/@/example/map",
                artifactId: id,
                render_token: "receipt",
                $elements_chain: `div:attr__id="${label}"`,
                $elements: [{ "attr__data-artifact-id": id }, label],
                $snapshot_data: [{ data: { id: label, "aria-labelledby": label, "data-artifact-id": id } }],
            },
        });
        expect(event?.properties?.roomId).toBe("/@/example/map");
        expect(maskedReplayAddress({ url: "https://play.test/@/example/a/room?secret" }).url).toBe(
            "https://play.test/@/example/a/room"
        );
        expect(JSON.stringify(event)).not.toContain(id);
        expect(JSON.stringify(event)).not.toContain("receipt");
    });
});

describe("maskedNetworkRequest", () => {
    it("keeps the address without its query and drops headers and bodies", () => {
        const masked = maskedNetworkRequest({
            name: "https://play.test/me?token=secret",
            requestHeaders: { authorization: "x" },
            requestBody: "{}",
            responseHeaders: { a: "b" },
            responseBody: '{"email":"a@b.co"}',
            status: 200,
        });
        expect(masked).toEqual({
            name: "https://play.test/me",
            requestHeaders: undefined,
            requestBody: undefined,
            responseHeaders: undefined,
            responseBody: undefined,
            status: 200,
        });
    });
});

describe("isEmailIdentity", () => {
    it("tells an email id from Orbit's", () => {
        expect(isEmailIdentity("sara@example.test")).toBe(true);
        expect(isEmailIdentity("3f0c9d2e-8a41-4b6a-9d55-0c1e7a2b4f10")).toBe(false);
        expect(isEmailIdentity(undefined)).toBe(false);
    });
});
