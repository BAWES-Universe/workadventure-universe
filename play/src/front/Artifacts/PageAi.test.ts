import { afterEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { pageAi } from "./PageAi";
import type { ArtifactAi, ArtifactAiRequest } from "./ArtifactApi";

vi.mock("./ArtifactApi", () => ({ aiOnArtifact: vi.fn() }));

const frame = { postMessage: vi.fn() } as unknown as Window & { postMessage: ReturnType<typeof vi.fn> };
const said = () => (frame.postMessage as unknown as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0]);
const message = (data: unknown, source: unknown = frame) => ({ data, source } as unknown as MessageEvent);
const settle = () =>
    new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });
const use = (request: string, inputs: unknown) => ({ universe: "use-ai", request, session: "s1", inputs });

function host(answer: (request: ArtifactAiRequest) => ArtifactAi | Promise<ArtifactAi>) {
    const ask = vi.fn((_id: string, _chat: unknown, request?: ArtifactAiRequest) =>
        Promise.resolve(answer(request ?? {}))
    );
    return { ask, ai: pageAi({ artifactId: "a1", chat: () => undefined, frame: () => frame, ask }) };
}

describe("a page's AI job in the window (item 45)", () => {
    afterEach(() => vi.clearAllMocks());

    it("answers the check the page makes on load: ready, used up or off", async () => {
        let view: ArtifactAi = { state: "on", usedUp: false };
        const { ai } = host(() => view);
        const check = (request: string) =>
            ai.onMessage(message({ universe: "use-ai", request, session: "s1", check: true }));
        check("c1");
        await settle();
        view = { state: "on", usedUp: true };
        check("c2");
        await settle();
        view = { state: "waiting" };
        check("c3");
        await settle();
        expect(said().map((one) => [one.request, one.status])).toEqual([
            ["c1", "ready"],
            ["c2", "used_up"],
            ["c3", "off"],
        ]);
    });

    it.each([
        ["waiting", false, "off"],
        ["stopped", false, "off"],
        ["on", true, "used_up"],
    ] as const)("keeps visitor inputs local when the job is %s and usedUp is %s", async (state, usedUp, status) => {
        const { ai, ask } = host(() => ({ state, usedUp }));
        ai.onMessage(message(use("r1", { name: "Maya" })));
        await settle();
        expect(ask.mock.calls.some(([, , request]) => request?.inputs !== undefined)).toBe(false);
        expect(said()[0]).toMatchObject({ status });
    });

    it("sends only the named values, hands the text back to the document that asked, and reads where it stands again", async () => {
        const { ai, ask } = host((request) => (request.inputs ? { status: "ok", text: "A story" } : { state: "on" }));
        ai.onMessage(message(use("r1", { name: "Maya", age: 5 })));
        await settle();
        // Where it stands is read first, so the line shown goes with what was typed
        expect(ask.mock.calls[1][2]).toEqual({ inputs: { name: "Maya", age: 5 }, toldMakersServer: false });
        expect(said()).toEqual([
            { universe: "ai-result", status: "ok", request: "r1", session: "s1", text: "A story" },
        ]);
        expect(ask).toHaveBeenCalledTimes(3);
        expect(get(ai.view).state).toBe("on");
    });

    it("says which line the person was shown, when it is the maker's own server", async () => {
        const { ai, ask } = host((request) =>
            request.inputs ? { status: "ok", text: "A story" } : { state: "on", makersServer: true }
        );
        await ai.load();
        ai.onMessage(message(use("r1", { name: "Maya" })));
        await settle();
        expect(ask.mock.calls[1][2]).toEqual({ inputs: { name: "Maya" }, toldMakersServer: true });
    });

    it("says used up, off or failed, never a half answer", async () => {
        let outcome: ArtifactAi = { status: "used_up" };
        const { ai } = host((request) => (request.inputs ? outcome : { state: "on" }));
        for (const [request, status] of [
            ["r1", "used_up"],
            ["r2", "off"],
            ["r3", "failed"],
            ["r4", "bad_input"],
        ]) {
            outcome = { status };
            ai.onMessage(message(use(request, { name: "Maya" })));
            // eslint-disable-next-line no-await-in-loop -- one use after another
            await settle();
        }
        expect(said().map((one) => one.status)).toEqual(["used_up", "off", "failed", "failed"]);
    });

    it("takes one use at a time", async () => {
        let finish: (answer: ArtifactAi) => void = () => undefined;
        const { ai, ask } = host((request) =>
            request.inputs
                ? new Promise<ArtifactAi>((resolve) => {
                      finish = resolve;
                  })
                : { state: "on" }
        );
        ai.onMessage(message(use("r1", { name: "Maya" })));
        ai.onMessage(message(use("r2", { name: "Sami" })));
        expect(said()).toEqual([{ universe: "ai-result", status: "busy", request: "r2", session: "s1" }]);
        await settle();
        // The look at where it stands, and the one use
        expect(ask).toHaveBeenCalledTimes(2);
        finish({ status: "ok", text: "A story" });
        await settle();
        expect(said()[1]).toMatchObject({ status: "ok", request: "r1" });
    });

    it("hears only its own frame and well-formed messages", async () => {
        const { ai, ask } = host(() => ({ state: "on" }));
        ai.onMessage(message(use("r1", { name: "Maya" }), {}));
        ai.onMessage(message({ universe: "use-app", request: "r1", session: "s1" }));
        ai.onMessage(message({ universe: "use-ai", request: "r1", inputs: { name: "x" } }));
        ai.onMessage(message({ universe: "use-ai", request: "not a plain id", session: "s1", check: true }));
        ai.onMessage(message(null));
        await settle();
        expect(ask).not.toHaveBeenCalled();
        ai.onMessage(message(use("r2", { nested: { no: true } })));
        await settle();
        expect(said()).toEqual([{ universe: "ai-result", status: "failed", request: "r2", session: "s1" }]);
    });

    it("keeps the owner's view after their yes and their stop, and says when the job changed", async () => {
        const owner = {
            job: { instruction: "Write", sends: [], returns: "A story", hash: "h" },
            state: "on",
            runsOn: "universe-ai",
            usesPerDay: 20,
            usesPerVisitor: 2,
            triesPerVisitor: 4,
            answerTokens: null,
            answerMax: 32000,
            usedToday: 0,
            keys: [],
            universeLeft: null,
            universeResetsAt: null,
            liveStillRuns: false,
            waitsForPublish: false,
        };
        const { ai, ask } = host(() => ({ state: "on", owner }));
        const approval = { hash: "h", runsOn: "universe-ai", usesPerDay: 20, usesPerVisitor: 2, triesPerVisitor: 4 };
        expect(await ai.approve(approval)).toBe("ok");
        expect(get(ai.view).owner).toEqual(owner);
        expect(await ai.stop()).toBe("ok");
        expect(ask.mock.calls[1][2]).toEqual({ stop: true });
        ask.mockRejectedValueOnce(Object.assign(new Error("changed"), { code: "changed" }));
        expect(await ai.approve(approval)).toBe("changed");
    });

    it("shows nothing when the server has no AI for pages", async () => {
        const { ai, ask } = host(() => ({ state: "on" }));
        ask.mockRejectedValue(new Error("not found"));
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        expect(await ai.load()).toEqual({ state: "none", usedUp: false, makerOut: false, makersServer: false });
    });
});
