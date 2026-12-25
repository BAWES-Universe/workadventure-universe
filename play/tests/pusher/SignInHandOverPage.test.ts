import { describe, expect, it, vi } from "vitest";
import { signInHandOverPage } from "../../src/pusher/controllers/SignInHandOverPage";

/** The page an app's sign-in comes back to: it hands what came back to one open page of ours, and uses nothing itself. */
function run(html: string, opener: unknown) {
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1];
    const posted: unknown[] = [];
    const channel = { onmessage: (_: { data: unknown }) => {}, postMessage: (data: unknown) => posted.push(data) };
    const Channel = function () {
        return channel;
    };
    const location = { origin: "https://play.test", pathname: "/oauth-popup-callback.html", replace: vi.fn() };
    const history = { replaceState: vi.fn() };
    const line = { textContent: "" };
    const close = vi.fn();
    const later: { ms: number; fn: () => void }[] = [];
    const timer = (fn: () => void, ms: number) => later.push({ fn, ms });
    let heard: (event: unknown) => void = () => {};
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function(
        "window",
        "history",
        "location",
        "document",
        "addEventListener",
        "BroadcastChannel",
        "setTimeout",
        "setInterval",
        "clearTimeout",
        "clearInterval",
        script
    )(
        { opener, close },
        history,
        location,
        { getElementById: () => line },
        (_: string, listener: (event: unknown) => void) => (heard = listener),
        Channel,
        timer,
        timer,
        () => {},
        () => {}
    );
    const id = (posted[0] as { id: string } | undefined)?.id;
    return {
        posted,
        id,
        location,
        history,
        line,
        close,
        hear: (event: unknown) => heard(event),
        say: (data: object) => channel.onmessage({ data: { id, ...data } }),
        after: (ms: number) => {
            const due = later.filter((one) => one.ms === ms);
            // A one-off timer runs once; the asking one stays
            if (ms === 1000) due.forEach((one) => later.splice(later.indexOf(one), 1));
            due.forEach((one) => one.fn());
        },
    };
}

describe("an app's sign-in return page", () => {
    it("asks on this site only, hands the code to the first page that answers, and shows how it ended", () => {
        const opener = { postMessage: vi.fn() };
        const ran = run(signInHandOverPage({ state: "s", code: "c" }), opener);
        const waiting = { type: "universe-sign-in-waiting", id: ran.id };
        expect(opener.postMessage).toHaveBeenCalledWith(waiting, "https://play.test");
        expect(ran.posted).toEqual([waiting]);
        expect(ran.history.replaceState).toHaveBeenCalledWith(null, "", "/oauth-popup-callback.html");

        ran.say({ type: "universe-sign-in-here", page: "one" });
        ran.say({ type: "universe-sign-in-here", page: "two" });
        // Nothing is handed over until the others have had a moment to answer
        expect(ran.posted).toHaveLength(1);
        ran.after(1000);
        expect(ran.posted.slice(1)).toEqual([
            {
                type: "universe-sign-in-return",
                id: ran.id,
                page: "one",
                state: "s",
                code: "c",
                until: expect.any(Number),
            },
        ]);
        // Another window's answer, and a page that was not chosen, settle nothing
        ran.say({ type: "universe-sign-in-finished", id: "other", page: "one", ok: true });
        ran.say({ type: "universe-sign-in-finished", page: "two", ok: true });
        expect(ran.location.replace).not.toHaveBeenCalled();
        ran.say({ type: "universe-sign-in-finished", page: "one", ok: true });
        expect(ran.location.replace).toHaveBeenCalledWith("/oauth-popup-callback.html?oauth=success");
    });

    it("ignores another site, and hands a ready-made app's session to the window that opened it", () => {
        const opener = { postMessage: vi.fn() };
        const ran = run(signInHandOverPage({ sessionUri: "urn:session:1" }), opener);
        const source = { postMessage: vi.fn() };
        const here = { type: "universe-sign-in-here", id: ran.id, page: "one" };
        ran.hear({ origin: "https://evil.test", data: here, source });
        expect(source.postMessage).not.toHaveBeenCalled();
        ran.hear({ origin: "https://play.test", data: here, source });
        ran.after(1000);
        expect(source.postMessage).toHaveBeenCalledWith(
            {
                type: "universe-sign-in-return",
                id: ran.id,
                page: "one",
                sessionUri: "urn:session:1",
                until: expect.any(Number),
            },
            "https://play.test"
        );
        ran.hear({
            origin: "https://play.test",
            data: { type: "universe-sign-in-finished", id: ran.id, page: "one", ok: false },
            source,
        });
        expect(ran.location.replace).toHaveBeenCalledWith(expect.stringContaining("oauth=error"));
    });

    it("prefers the page that started the sign-in, then the opening window, and asks the next when one could not use it", () => {
        const opener = { postMessage: vi.fn() };
        const ran = run(signInHandOverPage({ state: "s", code: "c" }), opener);
        const source = { postMessage: vi.fn() };
        opener.postMessage.mockClear();
        ran.say({ type: "universe-sign-in-here", page: "other", started: false });
        ran.hear({
            origin: "https://play.test",
            data: { type: "universe-sign-in-here", id: ran.id, page: "other", started: false },
            source,
        });
        ran.say({ type: "universe-sign-in-here", page: "starter", started: true });
        ran.after(1000);
        const given = (page: string) => ({
            type: "universe-sign-in-return",
            id: ran.id,
            page,
            state: "s",
            code: "c",
            until: expect.any(Number),
        });
        expect(ran.posted.at(-1)).toEqual(given("starter"));
        ran.say({ type: "universe-sign-in-finished", page: "starter", ok: false, again: true });
        expect(ran.location.replace).not.toHaveBeenCalled();
        expect(ran.line.textContent).toContain("Reload the Universe page you started it from");
        // It is not asked again; the next one is
        ran.say({ type: "universe-sign-in-here", page: "starter", started: true });
        ran.say({ type: "universe-sign-in-here", page: "second" });
        ran.after(1000);
        expect(ran.posted.at(-1)).toEqual(given("second"));
        ran.say({ type: "universe-sign-in-finished", page: "second", ok: false, again: true });
        // A little later a page that could not is asked again: it may have signed in since
        ran.after(10000);
        ran.say({ type: "universe-sign-in-here", page: "starter", started: true });
        ran.after(1000);
        expect(ran.posted.at(-1)).toEqual(given("starter"));
        ran.say({ type: "universe-sign-in-finished", page: "starter", ok: true });
        expect(ran.location.replace).toHaveBeenCalledWith("/oauth-popup-callback.html?oauth=success");
    });

    it("asks the next page when the chosen one never says it got it", () => {
        const ran = run(signInHandOverPage({ state: "s", code: "c" }), null);
        ran.say({ type: "universe-sign-in-here", page: "gone" });
        ran.after(1000);
        ran.after(10000);
        ran.after(1000);
        expect(ran.line.textContent).toContain("Reload your Universe page");
        ran.say({ type: "universe-sign-in-here", page: "two" });
        ran.after(1000);
        expect(ran.posted.at(-1)).toMatchObject({ type: "universe-sign-in-return", page: "two" });
        ran.say({ type: "universe-sign-in-got", page: "two" });
        expect(ran.line.textContent).toBe("Finishing your sign-in…");
        // The timer of the page that was given up on ends nothing
        ran.say({ type: "universe-sign-in-finished", page: "two", ok: true });
        expect(ran.location.replace).toHaveBeenCalledWith("/oauth-popup-callback.html?oauth=success");
        expect(ran.close).not.toHaveBeenCalled();
    });

    it("waits a moment more before passing on, so an answer held up by a sleeping computer counts", () => {
        const ran = run(signInHandOverPage({ state: "s", code: "c" }), null);
        ran.say({ type: "universe-sign-in-here", page: "one" });
        ran.after(1000);
        ran.after(10000);
        ran.say({ type: "universe-sign-in-got", page: "one" });
        ran.after(1000);
        const sent = ran.posted.length;
        ran.say({ type: "universe-sign-in-here", page: "two" });
        ran.after(1000);
        expect(ran.posted).toHaveLength(sent);
    });

    it("never sends a return again once a page that took it went silent", () => {
        const ran = run(signInHandOverPage({ sessionUri: "urn:session:1" }), null);
        ran.say({ type: "universe-sign-in-here", page: "one" });
        ran.after(1000);
        ran.say({ type: "universe-sign-in-got", page: "one" });
        const sent = ran.posted.length;
        ran.after(10000);
        ran.after(60000);
        expect(ran.close).toHaveBeenCalled();
        ran.say({ type: "universe-sign-in-here", page: "two" });
        ran.after(1000);
        ran.after(2000);
        expect(ran.posted).toHaveLength(sent);
        // Where the browser would not close the window
        ran.after(500);
        expect(ran.line.textContent).toBe("Close this window.");
    });

    it("keeps asking, says to reload, asks again when a page opens, and gives up after ten minutes", () => {
        const ran = run(signInHandOverPage({ state: "s", code: "c" }), null);
        ran.after(2000);
        ran.say({ type: "universe-sign-in-page-ready" });
        expect(ran.posted).toHaveLength(3);
        ran.after(6000);
        expect(ran.line.textContent).toContain("Reload your Universe page");
        expect(ran.line.textContent).toContain("If you did not start this, close this window.");
        ran.after(600000);
        expect(ran.line.textContent).toContain("start it again");
        ran.say({ type: "universe-sign-in-here", page: "late" });
        expect(ran.posted).toHaveLength(3);
    });

    it("lets nothing in the address break out of the script, and says to start again when nothing came back", () => {
        const page = signInHandOverPage({ sessionUri: "</script><script>alert(1)</script>" });
        expect(page).not.toContain("</script><script>alert(1)");
        const ran = run(signInHandOverPage({ state: "", code: "" }), null);
        expect(ran.posted).toEqual([]);
        expect(ran.line.textContent).toContain("start it again");
    });
});
