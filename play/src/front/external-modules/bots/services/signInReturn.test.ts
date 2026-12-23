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
    beforeEach(() => (channels.length = 0));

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
        noteSignInStarted();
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
});
