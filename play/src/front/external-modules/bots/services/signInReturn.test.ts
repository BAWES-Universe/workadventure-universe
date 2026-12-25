import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { answerSignInReturns, noteSignInStarted } from "./signInReturn";

/** The game's half of finishing an app's sign-in: one signed-in page takes what a window came back with, once. */
describe("finishing a sign-in a window came back with", () => {
    const channels: Channel[] = [];
    class Channel {
        onmessage: ((event: MessageEvent) => void) | null = null;
        postMessage = vi.fn();
        close = vi.fn();
        constructor(public name: string) {
            channels.push(this);
        }
        hear(data: unknown) {
            this.onmessage?.({ data } as MessageEvent);
        }
    }

    beforeAll(() => vi.stubGlobal("BroadcastChannel", Channel));
    afterAll(() => vi.unstubAllGlobals());
    beforeEach(() => {
        channels.length = 0;
        sessionStorage.clear();
        // What this browser started: an app's own sign-in with state "s", and a ready-made one
        localStorage.clear();
        localStorage.setItem("universe-sign-in-begun:one", JSON.stringify({ at: Date.now(), state: "s", by: "" }));
        localStorage.setItem("universe-sign-in-begun:two", JSON.stringify({ at: Date.now(), by: "" }));
    });

    /** The id this page called itself when it answered. */
    const answerTo = (channel: Channel, id: string) => {
        channel.hear({ type: "universe-sign-in-waiting", id });
        return (channel.postMessage.mock.calls.at(-1)?.[0] as { page: string }).page;
    };

    it("answers only while signed in, finishes only what was handed to it, once, and says how it ended", async () => {
        const finish = vi.fn(() => Promise.resolve());
        let signedIn = false;
        const stop = answerSignInReturns(finish, () => signedIn);
        const channel = channels[0];
        expect([channel.name, channel.postMessage.mock.calls[0][0]]).toEqual([
            "universe-sign-in",
            { type: "universe-sign-in-page-ready" },
        ]);
        channel.hear({ type: "universe-sign-in-waiting", id: "w" });
        expect(channel.postMessage).toHaveBeenCalledTimes(1);

        signedIn = true;
        const page = answerTo(channel, "w");
        channel.hear({ type: "universe-sign-in-return", id: "w", page: "another", state: "s", code: "c" });
        expect(finish).not.toHaveBeenCalled();
        channel.hear({ type: "universe-sign-in-return", id: "w", page, state: "s", code: "c" });
        channel.hear({ type: "universe-sign-in-return", id: "w", page, state: "s", code: "c" });
        await vi.waitFor(() =>
            expect(channel.postMessage).toHaveBeenLastCalledWith({
                type: "universe-sign-in-finished",
                id: "w",
                page,
                ok: true,
                again: false,
            })
        );
        expect(finish.mock.calls).toEqual([[{ state: "s", code: "c" }]]);
        stop();
        expect(channel.close).toHaveBeenCalled();
    });

    it("finishes a ready-made app's session through the opening window, on this site only", async () => {
        const finish = vi.fn(() => Promise.reject(new Error("no")));
        const stop = answerSignInReturns(finish, () => true);
        const source = { postMessage: vi.fn() };
        const event = (origin: string, data: unknown) => {
            const made = new MessageEvent("message", { data, origin });
            Object.defineProperty(made, "source", { value: source });
            window.dispatchEvent(made);
        };
        event("https://evil.test", { type: "universe-sign-in-waiting", id: "w" });
        expect(source.postMessage).not.toHaveBeenCalled();
        event(window.location.origin, { type: "universe-sign-in-waiting", id: "w" });
        const page = (source.postMessage.mock.calls[0][0] as { page: string }).page;
        event(window.location.origin, { type: "universe-sign-in-return", id: "w", page, sessionUri: "urn:1" });
        await vi.waitFor(() =>
            expect(source.postMessage).toHaveBeenLastCalledWith(
                { type: "universe-sign-in-finished", id: "w", page, ok: false, again: false },
                window.location.origin
            )
        );
        expect(finish).toHaveBeenCalledWith({ sessionUri: "urn:1" });
        stop();
    });

    it("says it started the sign-in until that is finished", async () => {
        const stop = answerSignInReturns(
            () => Promise.resolve(),
            () => true
        );
        const channel = channels[0];
        const started = (id: string) => {
            channel.hear({ type: "universe-sign-in-waiting", id });
            return channel.postMessage.mock.calls.at(-1)?.[0] as { page: string; started: boolean };
        };
        expect(started("a").started).toBe(false);
        noteSignInStarted("https://app.test/authorize?state=s");
        const { page, started: now } = started("b");
        expect(now).toBe(true);
        channel.hear({ type: "universe-sign-in-return", id: "b", page, state: "s", code: "c" });
        await vi.waitFor(() => expect(started("c").started).toBe(false));
        stop();
    });

    it("lets another page try only when the refusal used nothing", async () => {
        const refused = (status: number) => () => Promise.reject(Object.assign(new Error("no"), { status }));
        for (const [status, back, again] of [
            [401, { state: "s", code: "c" }, true],
            [404, { state: "s", code: "c" }, true],
            [401, { sessionUri: "urn:1" }, true],
            [403, { state: "s", code: "c" }, true],
            [403, { sessionUri: "urn:1" }, true],
            [404, { sessionUri: "urn:1" }, false],
            [502, { state: "s", code: "c" }, false],
        ] as const) {
            channels.length = 0;
            const stop = answerSignInReturns(refused(status), () => true);
            const channel = channels[0];
            const page = answerTo(channel, "w");
            channel.hear({ type: "universe-sign-in-return", id: "w", page, ...back });
            // One case at a time: each listens on its own channel
            // eslint-disable-next-line no-await-in-loop
            await vi.waitFor(() =>
                expect(channel.postMessage).toHaveBeenLastCalledWith({
                    type: "universe-sign-in-finished",
                    id: "w",
                    page,
                    ok: false,
                    again,
                })
            );
            stop();
        }
    });

    /** Hands a return to a page and says whether it sent it to Orbit. */
    const handed = async (back: object) => {
        const finish = vi.fn(() => Promise.resolve());
        channels.length = 0;
        const stop = answerSignInReturns(finish, () => true);
        const channel = channels[0];
        const page = answerTo(channel, "w");
        channel.hear({ type: "universe-sign-in-return", id: "w", page, ...back });
        await vi.waitFor(() =>
            expect(channel.postMessage.mock.calls.at(-1)?.[0]).toMatchObject({ type: "universe-sign-in-finished" })
        );
        stop();
        return [finish.mock.calls.length, channel.postMessage.mock.calls.at(-1)?.[0]];
    };
    const refusedFinal = [0, expect.objectContaining({ ok: false, again: false })];
    const finished = [1, expect.objectContaining({ ok: true })];

    it("never finishes a sign-in this browser did not start, or started too long ago", async () => {
        expect(await handed({ state: "someone-elses", code: "c" })).toEqual(refusedFinal);
        localStorage.setItem(
            "universe-sign-in-begun:old",
            JSON.stringify({ at: Date.now() - 11 * 60_000, state: "old", by: "" })
        );
        expect(await handed({ state: "old", code: "c" })).toEqual(refusedFinal);
        localStorage.clear();
        localStorage.setItem("universe-sign-in-begun:mine", JSON.stringify({ at: Date.now(), state: "mine", by: "" }));
        // A ready-made app's return needs a ready-made app's start: an app's own start does not count
        vi.resetModules();
        const fresh = await import("./signInReturn");
        const finish = vi.fn(() => Promise.resolve());
        channels.length = 0;
        const stop = fresh.answerSignInReturns(finish, () => true);
        const page = answerTo(channels[0], "w");
        channels[0].hear({ type: "universe-sign-in-return", id: "w", page, sessionUri: "urn:1" });
        expect(finish).not.toHaveBeenCalled();
        stop();
    });

    it("lets any page of the browser that started it finish it, a reloaded one too", async () => {
        localStorage.clear();
        noteSignInStarted("https://app.test/authorize?client_id=x&state=a%2Bb%3D");
        noteSignInStarted();
        // A page loaded afterwards knows only what the browser keeps
        vi.resetModules();
        const fresh = await import("./signInReturn");
        for (const back of [{ state: "a+b=", code: "c" }, { sessionUri: "urn:1" }]) {
            const finish = vi.fn(() => Promise.resolve());
            channels.length = 0;
            const stop = fresh.answerSignInReturns(finish, () => true);
            const page = answerTo(channels[0], "w");
            channels[0].hear({ type: "universe-sign-in-return", id: "w", page, ...back });
            expect(finish).toHaveBeenCalledWith(back);
            stop();
        }
        expect(await handed({ state: "a+b=", code: "c" })).toEqual(finished);
    });

    it("takes the same return again after a try that used nothing", async () => {
        const finish = vi
            .fn(() => Promise.resolve())
            .mockRejectedValueOnce(Object.assign(new Error("no"), { status: 401 }));
        const stop = answerSignInReturns(finish, () => true);
        const channel = channels[0];
        const page = answerTo(channel, "w");
        const back = { type: "universe-sign-in-return", id: "w", page, state: "s", code: "c" };
        const ended = (ok: boolean) =>
            vi.waitFor(() => expect(channel.postMessage.mock.calls.at(-1)?.[0]).toMatchObject({ ok }));
        channel.hear(back);
        await ended(false);
        channel.hear(back);
        await ended(true);
        expect(finish).toHaveBeenCalledTimes(2);
        stop();
    });

    it("finishes a ready-made app's sign-in only as the account that started it", async () => {
        localStorage.clear();
        noteSignInStarted(undefined, "anna@example.test");
        let account = "someone-else@example.test";
        const finish = vi.fn(() => Promise.resolve());
        const stop = answerSignInReturns(
            finish,
            () => true,
            () => account
        );
        const channel = channels[0];
        const page = answerTo(channel, "w");
        const back = { type: "universe-sign-in-return", id: "w", page, sessionUri: "urn:1" };
        channel.hear(back);
        expect(finish).not.toHaveBeenCalled();
        // Nothing was used: a page of the right account, or this one once it is, can still finish it
        expect(channel.postMessage.mock.calls.at(-1)?.[0]).toMatchObject({ ok: false, again: true });
        account = "anna@example.test";
        channel.hear(back);
        await vi.waitFor(() => expect(channel.postMessage.mock.calls.at(-1)?.[0]).toMatchObject({ ok: true }));
        expect(finish).toHaveBeenCalledTimes(1);
        stop();
    });

    it("keeps every start under its own key, so none writes over or pushes out another", () => {
        localStorage.clear();
        for (let index = 0; index < 12; index += 1) noteSignInStarted(`https://app.test/authorize?state=${index}`);
        expect(localStorage.length).toBe(12);
    });

    it("leaves alone a return that reaches it after the window stopped waiting", () => {
        const finish = vi.fn(() => Promise.resolve());
        const stop = answerSignInReturns(finish, () => true);
        const page = answerTo(channels[0], "w");
        const back = { type: "universe-sign-in-return", id: "w", page, state: "s", code: "c" };
        channels[0].hear({ ...back, until: Date.now() - 1 });
        expect(finish).not.toHaveBeenCalled();
        channels[0].hear({ ...back, until: Date.now() + 5000 });
        expect(channels[0].postMessage).toHaveBeenLastCalledWith({ type: "universe-sign-in-got", id: "w", page });
        expect(finish).toHaveBeenCalledTimes(1);
        stop();
    });
});
