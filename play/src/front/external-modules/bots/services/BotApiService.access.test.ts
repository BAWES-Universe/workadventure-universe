import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotApiService } from "./BotApiService";

vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: { getAuthToken: () => null, setAuthToken: vi.fn() },
}));
vi.mock("../../../Connection/AxiosUtils", () => ({ axiosToPusher: { get: vi.fn() } }));

const ORBIT = "https://orbit.test";
const BOTS = "https://bots.test";
const SESSION = `orb_sess_v2_${"c".repeat(64)}`;
// A signed-in player: the token the game holds carries the account's access token
const SIGNED_IN = `header.${btoa(JSON.stringify({ accessToken: "access-1" }))}.signature`;

function service(jwt = "header.e30.signature"): BotApiService {
    const api = new BotApiService();
    api.initialize(jwt, ORBIT, "room-1", BOTS);
    // The Orbit session is not what is under test
    vi.spyOn(
        api as unknown as { getAdminApiSessionToken: () => Promise<string> },
        "getAdminApiSessionToken"
    ).mockResolvedValue(SESSION);
    return api;
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("asking whether the player may use a bot", () => {
    beforeEach(() => {
        sessionStorage.clear();
        vi.restoreAllMocks();
    });

    it("says yes and no, with the owner's line for no", async () => {
        const fetchMock = vi.spyOn(globalThis, "fetch");
        fetchMock.mockResolvedValueOnce(json({ allowed: true }));
        await expect(service().getBotAccess("b1", "summon")).resolves.toEqual({ allowed: true });
        expect(fetchMock).toHaveBeenCalledWith(
            `${BOTS}/api/bots/b1/access`,
            expect.objectContaining({ method: "POST", body: JSON.stringify({ action: "summon" }) })
        );

        fetchMock.mockResolvedValueOnce(
            json({ allowed: false, code: "not_allowed", reason: "Nora's owner limits who can summon it" })
        );
        await expect(service().getBotAccess("b1", "summon")).resolves.toEqual({
            allowed: false,
            reason: "Nora's owner limits who can summon it",
        });
    });

    it("says who is asking, and tells a signed-in player whose login did not come along to sign in again", async () => {
        const fetchMock = vi.spyOn(globalThis, "fetch");
        fetchMock.mockResolvedValueOnce(json({ allowed: true }));
        await service().getBotAccess("b1", "summon", "uuid-1");
        expect(fetchMock).toHaveBeenCalledWith(
            `${BOTS}/api/bots/b1/access`,
            expect.objectContaining({ body: JSON.stringify({ action: "summon", playerUuid: "uuid-1" }) })
        );

        fetchMock.mockResolvedValueOnce(json({ error: "You can only ask for yourself", code: "not_you" }, 403));
        await expect(service().getBotAccess("b1", "summon", "uuid-1")).resolves.toEqual({
            allowed: null,
            signIn: true,
        });
    });

    it("does not know when it cannot find out, so the caller keeps showing the button", async () => {
        const fetchMock = vi.spyOn(globalThis, "fetch");
        fetchMock.mockResolvedValueOnce(json({ error: "x", code: "cannot_check" }, 503));
        await expect(service().getBotAccess("b1", "summon")).resolves.toEqual({ allowed: null });
        fetchMock.mockRejectedValueOnce(new TypeError("network"));
        await expect(service().getBotAccess("b1", "summon")).resolves.toEqual({ allowed: null });
        fetchMock.mockResolvedValueOnce(json({ nonsense: true }));
        await expect(service().getBotAccess("b1", "summon")).resolves.toEqual({ allowed: null });
    });
});

describe("a bot server that does not answer", () => {
    beforeEach(() => {
        sessionStorage.clear();
        vi.restoreAllMocks();
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("is 'unknown' after a few seconds, so the Summon button is not held back, and the request is cancelled", async () => {
        let signal: AbortSignal | undefined;
        vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
            signal = init?.signal ?? undefined;
            return new Promise<Response>(() => {
                // never answers
            });
        });

        const asked = service().getBotAccess("b1", "summon");
        await vi.advanceTimersByTimeAsync(3000);

        await expect(asked).resolves.toEqual({ allowed: null });
        expect(signal?.aborted).toBe(true);
    });
});

describe("a bot state lookup that does not answer", () => {
    beforeEach(() => {
        sessionStorage.clear();
        vi.restoreAllMocks();
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("gives up after ten seconds and cancels the request, so later lookups are not held back", async () => {
        let signal: AbortSignal | undefined;
        vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
            signal = init?.signal ?? undefined;
            return new Promise<Response>(() => {
                // never answers
            });
        });

        const asked = service().getDmStatus(["b1"]);
        await vi.advanceTimersByTimeAsync(10000);

        await expect(asked).resolves.toBeNull();
        expect(signal?.aborted).toBe(true);
    });

    it("gives up the same way when it is the Orbit sign-in that stalls", async () => {
        const api = service();
        vi.spyOn(
            api as unknown as { getAdminApiSessionToken: () => Promise<string> },
            "getAdminApiSessionToken"
        ).mockImplementation(
            () =>
                new Promise<string>(() => {
                    // never answers, and does not listen for an abort
                })
        );
        const asked = api.getDmStatus(["b1"]);
        await vi.advanceTimersByTimeAsync(10000);
        await expect(asked).resolves.toBeNull();
    });

    it("answers with the states when the bot server answers in time", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(json({ bots: { b1: "resting" } }));
        await expect(service().getDmStatus(["b1"])).resolves.toEqual({ b1: "resting" });
    });
});

describe("asking whether a bot hears voice notes, when nothing answers", () => {
    beforeEach(() => {
        sessionStorage.clear();
        vi.restoreAllMocks();
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("does not know after ten seconds when the Orbit sign-in stalls, so the chat never waits on it", async () => {
        const api = service();
        vi.spyOn(
            api as unknown as { getAdminApiSessionToken: () => Promise<string> },
            "getAdminApiSessionToken"
        ).mockImplementation(
            () =>
                new Promise<string>(() => {
                    // never answers, and does not listen for an abort
                })
        );
        const asked = api.getBotHears("b1");
        await vi.advanceTimersByTimeAsync(10000);
        await expect(asked).resolves.toBeNull();
    });

    it("gives up and cancels the request when the bot server stalls", async () => {
        let signal: AbortSignal | undefined;
        vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
            signal = init?.signal ?? undefined;
            return new Promise<Response>(() => {
                // never answers
            });
        });
        const asked = service().getBotHears("b1");
        await vi.advanceTimersByTimeAsync(10000);
        await expect(asked).resolves.toBeNull();
        expect(signal?.aborted).toBe(true);
    });

    it("answers yes or no when the bot server answers in time", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(json({ hears: true }));
        await expect(service().getBotHears("b1")).resolves.toBe(true);
        vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(json({ hears: false }));
        await expect(service().getBotHears("b1")).resolves.toBe(false);
    });
});

describe("an Orbit that does not answer about who may use a bot", () => {
    beforeEach(() => {
        sessionStorage.clear();
        vi.restoreAllMocks();
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    function untilCancelled(signal: AbortSignal | null | undefined): Promise<Response> {
        return new Promise<Response>((_resolve, reject) => {
            function onAbort() {
                signal?.removeEventListener("abort", onAbort);
                reject(new DOMException("aborted", "AbortError"));
            }
            signal?.addEventListener("abort", onAbort);
        });
    }

    it("fails the same way when it is the Orbit sign-in that stalls", async () => {
        const api = service();
        vi.spyOn(
            api as unknown as { getAdminApiSessionToken: () => Promise<string> },
            "getAdminApiSessionToken"
        ).mockImplementation(
            () =>
                new Promise<string>(() => {
                    // never answers, and does not listen for an abort
                })
        );
        const asked = api.getBotPermissions("b1");
        const failed = expect(asked).rejects.toThrow("Orbit did not answer in time");
        await vi.advanceTimersByTimeAsync(20000);
        await failed;
    });

    it("gives up on the page of kept nearby items and says none came back", async () => {
        const fetchMock = vi
            .spyOn(globalThis, "fetch")
            .mockImplementation((_url, init) => untilCancelled(init?.signal));
        const asked = service(SIGNED_IN).getNearbyShared();
        await vi.advanceTimersByTimeAsync(20000);
        await expect(asked).resolves.toBeNull();
        // It asked Orbit, and stopped waiting by cancelling the request
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    });

    it("asks for one person's kept nearby items, and turns down an Orbit that answers with everyone's (#1615)", async () => {
        const row = {
            itemKey: "l1",
            kind: "link",
            name: "https://bawes.net",
            link: "https://bawes.net",
            fileId: null,
            mimeType: null,
            size: null,
            isVideo: false,
            senderName: "Sara",
            mine: false,
            sentAt: "2026-10-29T20:19:00.000Z",
        };
        const fetchMock = vi
            .spyOn(globalThis, "fetch")
            .mockResolvedValueOnce(json({ items: [{ ...row, senderChatId: "@sara:chat.bawes.net" }], next: null }))
            .mockResolvedValueOnce(json({ items: [row], next: null }));
        const api = service(SIGNED_IN);
        const person = { chatId: "@sara:chat.bawes.net", name: "Sara" };

        await expect(api.getNearbyShared(undefined, person)).resolves.toEqual(
            expect.objectContaining({ items: [expect.objectContaining({ itemKey: "l1" })] })
        );
        expect(fetchMock.mock.calls[0][0] as string).toContain(
            "/api/me/nearby-shared?with=%40sara%3Achat.bawes.net&name=Sara"
        );
        // An older Orbit leaves out the sender's account: it ignored the person.
        await expect(api.getNearbyShared("c1", person)).resolves.toBeNull();
    });

    const requests: Array<[string, (api: BotApiService) => Promise<unknown>]> = [
        ["a read", (api) => api.getBotPermissions("b1")],
        ["a change", (api) => api.saveBotPermissions("b1", { privateBot: true })],
        ["a row change", (api) => api.saveBotRule("b1", { roleId: "r1" }, { dm: "no" })],
        ["a removal", (api) => api.deleteBotRule("b1", { roleId: "r1" })],
    ];

    it.each(requests)("fails %s after a while instead of holding the page", async (_name, call) => {
        vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => untilCancelled(init?.signal));
        const failed = expect(call(service())).rejects.toThrow("Orbit did not answer in time");
        await vi.advanceTimersByTimeAsync(20000);
        await failed;
    });

    const brickWrites: Array<[string, (api: BotApiService) => Promise<unknown>]> = [
        ["switching a Brick", (api) => api.setBrickEnabled("b1", false)],
        ["saving a Brick", (api) => api.changeMyBrick("b1", { name: "Recipes" })],
        ["making a Brick", (api) => api.makeMyBrick({ name: "Recipes" })],
        ["deleting a Brick", (api) => api.deleteMyBrick("b1")],
        ["bringing a Brick back", (api) => api.undoMyBrick("b1")],
        ["reading a Brick's computer", (api) => api.getBrickComputer("b1")],
        ["a tap on a Brick's computer", (api) => api.brickComputerAction("b1", "stop")],
        [
            "a tap that fills in details",
            (api) => api.brickComputerAction("b1", "fill-details", { what: "x", where: "y" }),
        ],
        ["dismissing a computer notice", (api) => api.dismissBrickComputerNotice("b1", "j1")],
        ["pausing one computer job", (api) => api.brickComputerJobAction("b1", "j1", "pause")],
        [
            "doing one computer job first now",
            (api) => api.brickComputerJobAction("b1", "j1", "first", { pauseRunning: true }),
        ],
        ["telling one computer job something new", (api) => api.noteToBrickComputerJob("b1", "j1", "Use 12 March")],
        ["reading one computer job's Activity", (api) => api.getBrickComputerJobActivity("b1", "j1")],
        ["reading the Bricks of a room", (api) => api.getRoomBricks("/@/team/universe/room")],
        ["giving a Brick a home", (api) => api.placeBrickHome("b1", "/@/team/universe/room", {})],
        ["reading where a Brick lives", (api) => api.getBrickHome("b1")],
        ["taking a Brick out of its room", (api) => api.takeBrickOut("b1")],
        ["choosing an App action's own setting", (api) => api.setMcpToolSetting("b1", "s1", "a1", "off")],
    ];

    it.each(brickWrites)("fails %s in time when Orbit never answers", async (_name, call) => {
        vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => untilCancelled(init?.signal));
        const failed = expect(call(service())).rejects.toThrow("Orbit did not answer in time");
        await vi.advanceTimersByTimeAsync(20000);
        await failed;
    });

    it("says a screen request whose answer never ends failed, as it does when there is no answer", async () => {
        const stalled = {
            ok: true,
            status: 200,
            headers: new Headers({ "Content-Type": "application/json" }),
            json: () =>
                new Promise(() => {
                    // the body never ends
                }),
            text: () =>
                new Promise(() => {
                    // the body never ends
                }),
        } as unknown as Response;
        vi.spyOn(globalThis, "fetch").mockResolvedValue(stalled);
        const failed = expect(service().screenTicketForBrick("b1", "input")).resolves.toBe("failed");
        await vi.advanceTimersByTimeAsync(20000);
        await failed;
    });

    it("says a screen request that never gets an answer failed, and a computer with no screen has none", async () => {
        vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => untilCancelled(init?.signal));
        const failed = expect(service().screenTicketForBrick("b1", "watch")).resolves.toBe("failed");
        await vi.advanceTimersByTimeAsync(20000);
        await failed;
        vi.restoreAllMocks();
        vi.spyOn(globalThis, "fetch").mockResolvedValue(
            new Response(JSON.stringify({ error: "resting" }), {
                status: 409,
                headers: { "Content-Type": "application/json" },
            })
        );
        await expect(service().screenTicketForBrick("b1", "watch")).resolves.toBeUndefined();
        vi.restoreAllMocks();
        vi.spyOn(globalThis, "fetch").mockResolvedValue(
            new Response(JSON.stringify({ error: "down" }), {
                status: 502,
                headers: { "Content-Type": "application/json" },
            })
        );
        await expect(service().screenTicketForBrick("b1", "watch")).resolves.toBe("failed");
    });

    it("gives the screen ticket Orbit made, and asks for the mode the person is in", async () => {
        const fetched = vi.spyOn(globalThis, "fetch").mockResolvedValue(
            new Response(JSON.stringify({ ticket: "sct1.abc.def", mode: "input" }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
            })
        );
        await expect(service().screenTicketForBrick("b1", "input")).resolves.toEqual({ ticket: "sct1.abc.def" });
        const asked = fetched.mock.calls.find(([url]) =>
            (typeof url === "string" ? url : url instanceof URL ? url.href : url.url).includes(
                "/api/bricks/b1/computer/screen"
            )
        );
        expect(JSON.parse(asked?.[1]?.body as string)).toEqual({ mode: "input" });
    });

    it.each(brickWrites)("fails %s in time when Orbit answers but its body never ends", async (_name, call) => {
        const stalled = {
            ok: true,
            status: 200,
            headers: new Headers({ "Content-Type": "application/json" }),
            json: () =>
                new Promise(() => {
                    // the body never ends
                }),
            text: () =>
                new Promise(() => {
                    // the body never ends
                }),
        } as unknown as Response;
        vi.spyOn(globalThis, "fetch").mockResolvedValue(stalled);
        const failed = expect(call(service())).rejects.toThrow("Orbit did not answer in time");
        await vi.advanceTimersByTimeAsync(20000);
        await failed;
    });
});

describe("summoning a bot the owner limits", () => {
    beforeEach(() => {
        sessionStorage.clear();
        vi.restoreAllMocks();
    });

    it("hands back the owner's line as it is, as a not_allowed failure", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
            json({ summoned: false, error: "Nora's owner limits who can summon it", code: "not_allowed" }, 403)
        );
        await expect(service().summonBot("b1", "u1", 1, 2)).resolves.toEqual({
            summoned: false,
            failure: "not_allowed",
            reason: "Nora's owner limits who can summon it",
        });
    });

    it("hands back the can't-check line too", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
            json(
                { summoned: false, error: "Nora can't check that right now. Try again soon.", code: "cannot_check" },
                503
            )
        );
        await expect(service().summonBot("b1", "u1", 1, 2)).resolves.toEqual({
            summoned: false,
            failure: "cannot_check",
            reason: "Nora can't check that right now. Try again soon.",
        });
    });

    it("leaves every other failure as it was, with no owner line", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(json({ error: "Bot not found or not spawned" }, 404));
        await expect(service().summonBot("b1", "u1", 1, 2)).resolves.toEqual({ summoned: false, failure: "not_here" });
    });
});

describe("saving who may use a bot", () => {
    beforeEach(() => {
        sessionStorage.clear();
        vi.restoreAllMocks();
    });

    it("sends only what changed, to Orbit", async () => {
        const fetchMock = vi
            .spyOn(globalThis, "fetch")
            .mockResolvedValue(json({ privateBot: true, rules: [], roles: [] }));
        const saved = await service().saveBotPermissions("b1", { privateBot: true });
        expect(saved.privateBot).toBe(true);
        expect(fetchMock).toHaveBeenCalledWith(
            `${ORBIT}/api/bots/b1/permissions`,
            expect.objectContaining({ method: "PUT", body: JSON.stringify({ privateBot: true }) })
        );
    });

    it("names the subject and only the actions set when saving a rule", async () => {
        const fetchMock = vi
            .spyOn(globalThis, "fetch")
            .mockResolvedValue(json({ id: "r1", roleId: "role-1", chat: "no" }));
        const rule = await service().saveBotRule("b1", { roleId: "role-1" }, { chat: "no" });
        expect(rule.chat).toBe("no");
        expect(fetchMock).toHaveBeenCalledWith(
            `${ORBIT}/api/bots/b1/permissions/rules`,
            expect.objectContaining({ method: "PUT", body: JSON.stringify({ roleId: "role-1", chat: "no" }) })
        );
    });

    it("takes a row off by role or by person", async () => {
        const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ ok: true }));
        await service().deleteBotRule("b1", { roleId: "role 1" });
        await service().deleteBotRule("b1", { userId: "u1" });
        expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
            `${ORBIT}/api/bots/b1/permissions/rules?roleId=role%201`,
            `${ORBIT}/api/bots/b1/permissions/rules?userId=u1`,
        ]);
    });

    it("fails loudly when Orbit refuses, with Orbit's line", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ error: "The bot's owner always has access" }, 400));
        await expect(service().saveBotRule("b1", { userId: "u1" }, { chat: "no" })).rejects.toThrow(
            "The bot's owner always has access"
        );
    });
});

describe("the calls on one computer job (computers plan, piece 7)", () => {
    beforeEach(() => {
        sessionStorage.clear();
        vi.restoreAllMocks();
    });

    it("sends each to its own route on Orbit, with only what that call needs", async () => {
        const fetchMock = vi
            .spyOn(globalThis, "fetch")
            .mockImplementation(() => Promise.resolve(json({ computer: {} })));
        const api = service();
        await api.brickComputerJobAction("b 1", "j/1", "pause");
        await api.brickComputerJobAction("b 1", "j/1", "resume");
        await api.brickComputerJobAction("b 1", "j/1", "first");
        await api.brickComputerJobAction("b 1", "j/1", "first", { pauseRunning: true });
        await api.brickComputerJobAction("b 1", "j/1", "cancel");
        await api.noteToBrickComputerJob("b 1", "j/1", "Use 12 March");
        await api.getBrickComputerJobActivity("b 1", "j/1");
        const sent = fetchMock.mock.calls.map(([url, init]) => [url, init?.method ?? "GET", init?.body ?? null]);
        const job = `${ORBIT}/api/bricks/b%201/computer/jobs/j%2F1`;
        expect(sent).toEqual([
            [`${job}/pause`, "POST", null],
            [`${job}/resume`, "POST", null],
            [`${job}/first`, "POST", null],
            [`${job}/first`, "POST", JSON.stringify({ pauseRunning: true })],
            [`${job}/cancel`, "POST", null],
            [`${job}/note`, "POST", JSON.stringify({ text: "Use 12 March" })],
            [`${job}/activity`, "GET", null],
        ]);
    });

    // GPT's seventh note, D2: Stop carries the jobs the person saw, so Orbit ends only those (never one that began since)
    it("sends the shown jobs with Stop as `{ confirmedJobIds }`, with the tap's own id, and no body when there are none", async () => {
        const fetchMock = vi
            .spyOn(globalThis, "fetch")
            .mockImplementation(() => Promise.resolve(json({ computer: {}, stopped: 2, left: [] })));
        const api = service();
        await api.brickComputerAction("b1", "stop", undefined, "cmd-00000005", ["j1", "j2"]);
        await api.brickComputerAction("b1", "stop", undefined, "cmd-00000006", ["j3"]);
        await api.brickComputerAction("b1", "give", undefined, undefined, ["j9"]);
        const sent = fetchMock.mock.calls.map(([url, init]) => [
            (url as string).replace(/^.*\/api\/bricks\//, ""),
            init?.method,
            init?.body ?? null,
            (init?.headers as Record<string, string> | undefined)?.["X-Computer-Command"],
        ]);
        expect(sent).toEqual([
            ["b1/computer/stop", "POST", JSON.stringify({ confirmedJobIds: ["j1", "j2"] }), "cmd-00000005"],
            ["b1/computer/stop", "POST", JSON.stringify({ confirmedJobIds: ["j3"] }), "cmd-00000006"],
            // Only Stop carries them
            ["b1/computer", "POST", null, undefined],
        ]);
    });

    // GPT's sixth answer, finding 4: the control's own id travels in a header, so Orbit does that control once however often the request goes out.
    it("carries a control's own id in its header, on every kind of control, and leaves it off when there is none or it is not of Orbit's shape", async () => {
        const fetchMock = vi
            .spyOn(globalThis, "fetch")
            .mockImplementation(() => Promise.resolve(json({ computer: {} })));
        const api = service();
        await api.brickComputerJobAction("b1", "j1", "pause", { commandId: "cmd-00000001" });
        await api.brickComputerJobAction("b1", "j1", "first", { pauseRunning: true, commandId: "cmd-00000002" });
        await api.noteToBrickComputerJob("b1", "j1", "Use 12 March", "cmd-00000003");
        await api.brickComputerAction("b1", "stop", undefined, "cmd-00000004");
        await api.brickComputerJobAction("b1", "j1", "cancel");
        await api.brickComputerJobAction("b1", "j1", "cancel", { commandId: "no spaces allowed" });
        const ids = fetchMock.mock.calls.map(
            ([, init]) => (init?.headers as Record<string, string> | undefined)?.["X-Computer-Command"]
        );
        expect(ids).toEqual(["cmd-00000001", "cmd-00000002", "cmd-00000003", "cmd-00000004", undefined, undefined]);
    });

    it("sends expected in the body of a Cancel that goes without a question, and in no other call", async () => {
        const fetchMock = vi
            .spyOn(globalThis, "fetch")
            .mockImplementation(() => Promise.resolve(json({ ok: false, reason: "started" })));
        const api = service();
        expect(await api.brickComputerJobAction("b1", "j1", "cancel", { expected: "not_started" })).toEqual({
            ok: false,
            reason: "started",
        });
        await api.brickComputerJobAction("b1", "j1", "cancel");
        await api.brickComputerJobAction("b1", "j1", "pause", { expected: "not_started" });
        expect(fetchMock.mock.calls.map(([, init]) => init?.body ?? null)).toEqual([
            JSON.stringify({ expected: "not_started" }),
            null,
            null,
        ]);
    });

    it("sends the SAME id again when a renewed sign-in resends the request, so the control is done once", async () => {
        const fetchMock = vi
            .spyOn(globalThis, "fetch")
            .mockImplementationOnce(() => Promise.resolve(json({ error: "expired" }, 401)))
            .mockImplementation(() => Promise.resolve(json({ computer: {} })));
        // A sign-in the service can renew (its payload holds an access token)
        const api = service("header.eyJhY2Nlc3NUb2tlbiI6InRvayJ9.signature");
        // The first answer is a 401: the session is renewed and the very same request goes out again
        vi.spyOn(
            api as unknown as { fetchSessionTokenFromAdminApi: () => Promise<string> },
            "fetchSessionTokenFromAdminApi"
        ).mockResolvedValue("orb_sess_v2_renewed");
        await api.brickComputerJobAction("b1", "j1", "pause", { commandId: "cmd-00000009" });
        const ids = fetchMock.mock.calls
            .map(([, init]) => (init?.headers as Record<string, string> | undefined)?.["X-Computer-Command"])
            .filter((id) => id !== undefined);
        expect(ids.length).toBeGreaterThanOrEqual(2);
        expect(new Set(ids)).toEqual(new Set(["cmd-00000009"]));
    });

    it("passes on why Orbit refused, so the panel can say it", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue(
            json({ error: "Hand it back first", reason: "taken_over" }, 409)
        );
        await expect(service().brickComputerJobAction("b1", "j1", "pause")).rejects.toMatchObject({
            status: 409,
            reason: "taken_over",
        });
    });
});

describe("a live view that does not come", () => {
    beforeEach(() => {
        sessionStorage.clear();
        vi.restoreAllMocks();
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("gives up after ten seconds and cancels the request, so requests do not pile up", async () => {
        let signal: AbortSignal | undefined;
        vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
            signal = init?.signal ?? undefined;
            return new Promise<Response>(() => {
                // never answers
            });
        });

        const asked = service(SIGNED_IN).getLiveView();
        await vi.advanceTimersByTimeAsync(10_000);

        await expect(asked).resolves.toBeNull();
        expect(signal?.aborted).toBe(true);
    });
});
