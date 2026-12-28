import { describe, expect, it, vi } from "vitest";
import {
    ChatAccountJobs,
    chatJobRecords,
    ChatAccounts,
    NotTheirChatAccount,
    storedFileLink,
} from "../../src/pusher/services/ChatAccounts";
import type {
    ChatServerCall,
    JobRecord,
    JobRecords,
    RemovalGuard,
    TurnNote,
} from "../../src/pusher/services/ChatAccounts";

/** A small stand-in for the chat server. The steps were also run against a real Synapse 1.140.0. */
function chatServer(users: Record<string, Record<string, unknown>>, signInServices = ["oidc"]) {
    const calls: { method: string; path: string; body?: unknown; token?: string }[] = [];
    const rooms: Record<
        string,
        {
            members: string[];
            events: Record<string, unknown>[];
            openToAll?: boolean;
            runners?: string[];
            elsewhere?: number;
            /** Answered one by one instead of `events`: `from` is the number of the page. */
            pages?: { chunk: Record<string, unknown>[]; end?: string }[];
        }
    > = {};
    const joined = new Map<string, Set<string>>();
    /** Parts of paths this chat server answers with a fault. */
    const refuses: string[] = [];
    const call: ChatServerCall = (method, path, body, token) => {
        calls.push({ method, path, body, token });
        const url = decodeURIComponent(path.split("?")[0]);
        const ok = (data: unknown) => Promise.resolve({ status: 200, data });
        const no = (status: number) => Promise.resolve({ status, data: {} });
        if (refuses.some((part) => url.includes(part))) return no(500);
        let match: RegExpMatchArray | null;
        if ((match = url.match(/threepid\/email\/users\/(.+)$/))) {
            const found = Object.entries(users).find(([, user]) =>
                (user.threepids as { address: string }[] | undefined)?.some((t) => t.address === match![1])
            );
            return found ? ok({ user_id: found[0] }) : no(404);
        }
        if (url.endsWith("/devices")) return ok({ devices: [{ device_id: "OLD" }] });
        if (url.endsWith("/delete_devices")) return ok({});
        if ((match = url.match(/admin\/v2\/users\/(.+)$/))) {
            const user = users[match[1]];
            if (!user) return no(404);
            if (method === "put") Object.assign(user, body);
            return ok(user);
        }
        if (url.endsWith("/redact")) return ok({ redact_id: "r1" });
        if (url.includes("redact_status")) return ok({ status: "complete", failed_redactions: {} });
        if (url === "_matrix/client/v3/login") {
            return ok({ flows: [{ type: "m.login.sso", identity_providers: signInServices.map((id) => ({ id })) }] });
        }
        if ((match = url.match(/admin\/v1\/auth_providers\/([^/]+)\/users\/(.+)$/))) {
            const found = Object.entries(users).find(([, user]) =>
                (user.external_ids as { auth_provider: string; external_id: string }[]).some(
                    (link) => link.auth_provider === match?.[1] && link.external_id === match?.[2]
                )
            );
            return found ? ok({ user_id: found[0] }) : no(404);
        }
        if (url.endsWith("/login")) return ok({ access_token: `token of ${url.split("/").at(-2)}` });
        if (url.endsWith("account/whoami")) return ok({ user_id: "@admin:chat" });
        if (url.endsWith("joined_rooms")) return ok({ joined_rooms: [...(joined.get(token ?? "admin") ?? [])] });
        if (url === "_synapse/admin/v1/rooms") {
            return ok({
                rooms: Object.entries(rooms).map(([id, room]) => ({
                    room_id: id,
                    joined_local_members: room.members.length,
                    joined_members: room.members.length + (room.elsewhere ?? 0),
                    name: `name of ${id}`,
                })),
            });
        }
        if ((match = url.match(/admin\/v1\/rooms\/([^/]+)\/members$/))) return ok({ members: rooms[match[1]].members });
        if ((match = url.match(/admin\/v1\/rooms\/([^/]+)\/state$/))) {
            const users = Object.fromEntries((rooms[match[1]].runners ?? []).map((runner) => [runner, 100]));
            return ok({ state: [{ type: "m.room.power_levels", content: { users } }] });
        }
        if ((match = url.match(/admin\/v1\/rooms\/([^/]+)\/messages$/))) {
            const { events, pages } = rooms[match[1]];
            const from = new URLSearchParams(path.split("?")[1]).get("from");
            return ok(pages ? pages[Number(from ?? 0)] : { chunk: events });
        }
        if ((match = url.match(/v3\/join\/(.+)$/))) {
            const room = rooms[match[1]];
            const invited = calls.some((c) => c.path.includes("/invite"));
            return room.openToAll || invited ? ok({}) : no(403);
        }
        if ((match = url.match(/admin\/v1\/media\/chat\/(.+)$/))) {
            const owner = match[1] === "mine" ? "@sam:chat" : match[1] === "theirs" ? "@kim:chat" : undefined;
            return owner ? ok({ media_info: { user_id: owner } }) : no(404);
        }
        if (url.endsWith("/media")) {
            return ok({ deleted_media: [], media: [{ media_id: "mine", upload_name: "cat.png", media_length: 3 }] });
        }
        if (url.includes("/profile/")) return ok({});
        return ok({});
    };
    const chat = new ChatAccounts(call, "chat", { pollMs: 1, now: () => 1_000_000 });
    const did = (part: string) => calls.filter((c) => decodeURIComponent(c.path).includes(part));
    return { chat, calls, did, rooms, joined, refuses };
}

const me = () => ({
    creation_ts: 100,
    deactivated: false,
    external_ids: [{ auth_provider: "oidc", external_id: "sam@corp.com" }],
    threepids: [{ medium: "email", address: "sam@corp.com" }],
});
const person = { subject: "sam@corp.com", email: "sam@corp.com", chatId: "@sam:chat" };

describe("the chat side of deleting an account", () => {
    it("touches nothing of an account it cannot show is theirs", async () => {
        const { chat, calls } = chatServer({ "@sam:chat": { ...me(), external_ids: [], threepids: [] } });
        await expect(chat.remove(person, true)).rejects.toBeInstanceOf(NotTheirChatAccount);
        expect(calls.every((c) => c.method === "get")).toBe(true);
    });

    it("leaves alone an account made after they asked", async () => {
        const { chat, calls } = chatServer({ "@sam1:chat": me() });
        await chat.remove({ ...person, chatId: null, createdBefore: 50_000 }, true);
        expect(calls.every((c) => c.method === "get")).toBe(true);
    });

    it("leaves alone every account made since the start of time, when that is the moment given", async () => {
        const { chat, calls } = chatServer({ "@sam:chat": me() });
        await chat.remove({ ...person, createdBefore: 0 }, true);
        expect(calls.every((c) => c.method === "get")).toBe(true);
    });

    // Two sign-in services can give two people the same subject
    const sameSubject = () => ({
        "@sam:chat": { ...me(), external_ids: [{ auth_provider: "oidc-a", external_id: "123" }], threepids: [] },
        "@kim:chat": { ...me(), external_ids: [{ auth_provider: "oidc-b", external_id: "123" }], threepids: [] },
    });
    const numbered = { subject: "123", email: "sam@corp.com", chatId: "@sam:chat" };

    it("closes only the account under their own sign-in service when another gives the same subject", async () => {
        const { chat, did } = chatServer(sameSubject(), ["oidc-a", "oidc-b"]);
        expect((await chat.files({ ...numbered, provider: "oidc-a" })).files.length).toBe(1);
        await chat.remove({ ...numbered, provider: "oidc-a" }, true);
        expect(did("deactivate").map((c) => decodeURIComponent(c.path))).toEqual([
            "_synapse/admin/v1/deactivate/@sam:chat",
        ]);
        expect(did("@kim:chat").every((c) => c.method === "get")).toBe(true);
    });

    it("touches neither where it cannot be told which service is theirs", async () => {
        const { chat, calls } = chatServer(sameSubject(), ["oidc-a", "oidc-b"]);
        await expect(chat.remove(numbered, true)).rejects.toBeInstanceOf(NotTheirChatAccount);
        await expect(chat.messages(numbered)).rejects.toBeInstanceOf(NotTheirChatAccount);
        expect(calls.every((c) => c.method === "get")).toBe(true);
    });

    it("does not take an account of a service no longer offered for theirs, nor say it is done without it", async () => {
        const { chat, calls } = chatServer({ "@sam:chat": me() }, ["oidc-new"]);
        await expect(chat.remove(person, true)).rejects.toBeInstanceOf(NotTheirChatAccount);
        expect(calls.every((c) => c.method === "get")).toBe(true);
    });

    it("does not say it is done when the service named is not one the chat server offers", async () => {
        const { chat, calls } = chatServer(sameSubject(), ["oidc-a", "oidc-b"]);
        const misnamed = { subject: "123", provider: "a" };
        await expect(chat.remove(misnamed, true)).rejects.toBeInstanceOf(NotTheirChatAccount);
        await expect(chat.files(misnamed)).rejects.toBeInstanceOf(NotTheirChatAccount);
        expect(calls.every((c) => c.method === "get")).toBe(true);
    });

    it("finds an account by the service named also when that one is offered no longer", async () => {
        const { "@sam:chat": sam } = sameSubject();
        const { chat, did } = chatServer({ "@sam:chat": sam }, ["oidc-new"]);
        await chat.remove({ subject: "123", provider: "oidc-a" }, true);
        expect(did("deactivate").length).toBe(1);
    });

    it("looks past an empty page of a room for what comes after it", async () => {
        const { chat, did, rooms } = chatServer({ "@sam:chat": me() });
        const line = {
            event_id: "$join",
            type: "m.room.member",
            state_key: "@sam:chat",
            content: { membership: "join", displayname: "Sam" },
        };
        rooms["!a:chat"] = {
            members: ["@kim:chat"],
            events: [],
            runners: ["@kim:chat"],
            pages: [{ chunk: [], end: "1" }, { chunk: [line] }],
        };
        const { chats } = await chat.messages(person);
        expect(chats[0]?.messages.length).toBe(1);
        await chat.remove(person, false);
        expect(did("/redact/$join").length).toBeGreaterThan(0);
    });

    it("locks and unlocks", async () => {
        const { chat, did } = chatServer({ "@sam:chat": me() });
        await chat.lock(person, true);
        await chat.lock(person, false);
        expect(did("admin/v2/users/@sam:chat").flatMap((c) => (c.method === "put" ? [c.body] : []))).toEqual([
            { locked: true },
            { locked: false },
        ]);
    });

    it("leaves the lock to the server that has taken the removal over", async () => {
        const { chat, did, refuses } = chatServer({ "@sam:chat": me() });
        refuses.push("/deactivate/");
        // Taken over once the last step has been tried
        const guard = {
            check: () => (did("/deactivate/").length > 0 ? Promise.reject(new Error("taken over")) : Promise.resolve()),
            owe: () => Promise.resolve(),
            paid: vi.fn(() => Promise.resolve()),
            left: vi.fn(() => Promise.resolve()),
        };
        await expect(chat.remove(person, true, guard)).rejects.toThrow("500");
        expect(guard.paid).not.toHaveBeenCalled();
        const locks = did("admin/v2/users/@sam:chat").flatMap((c) => (c.method === "put" ? [c.body] : []));
        expect(locks.at(-1)).toEqual({ locked: false });
    });

    it("locks the account again when the chat server does not close it", async () => {
        const users = { "@sam:chat": me() };
        const { chat, did, refuses } = chatServer(users);
        refuses.push("/deactivate/");
        await expect(chat.remove(person, true)).rejects.toThrow("500");
        const locks = did("admin/v2/users/@sam:chat").flatMap((c) => (c.method === "put" ? [c.body] : []));
        expect(locks.at(-1)).toEqual({ locked: true });
    });

    it("erases, closes and cuts the sign-in link", async () => {
        const { chat, did, calls, rooms } = chatServer({ "@sam:chat": me() });
        rooms["!a:chat"] = { members: ["@kim:chat"], events: [] };
        await chat.remove(person, true);
        expect(did("/redact")[0]?.path).toContain("_synapse/admin/v1/user/");
        expect(did("deactivate")[0]?.body).toEqual({ erase: true });
        expect(did("admin/v2/users/@sam:chat").at(-1)?.body).toEqual({ external_ids: [] });
        const order = calls.map((c) => decodeURIComponent(c.path));
        expect(order.findIndex((p) => p.includes("/redact"))).toBeLessThan(
            order.findIndex((p) => p.includes("deactivate"))
        );
    });

    it("signs out their open chats before the account is unlocked for the last steps", async () => {
        const { chat, calls } = chatServer({ "@sam:chat": me() });
        await chat.remove(person, true);
        const steps = calls.map((c) => (c.path.includes("delete_devices") ? c.body : JSON.stringify(c.body)));
        const out = calls.findIndex((c) => c.path.includes("delete_devices"));
        expect(calls[out].body).toEqual({ devices: ["OLD"] });
        expect(out).toBeLessThan(steps.indexOf('{"locked":false}'));
    });

    it("leaves alone an account of another sign-in that still carries their address", async () => {
        const { chat, calls } = chatServer({
            "@old:chat": { ...me(), external_ids: [{ auth_provider: "oidc", external_id: "somebody-else" }] },
        });
        await chat.remove({ ...person, chatId: null }, true);
        expect(calls.every((c) => c.method === "get")).toBe(true);
    });

    // The address has passed on: the accounts carrying it are known to other sign-ins, or to nothing but the address
    const leftBehind = {
        "known by the address as its sign-in": {
            external_ids: [{ auth_provider: "oidc", external_id: "sam@corp.com" }],
            threepids: [],
        },
        "carrying the address and no sign-in": {
            external_ids: [],
            threepids: [{ medium: "email", address: "sam@corp.com" }],
        },
    };

    for (const [kind, links] of Object.entries(leftBehind)) {
        it(`gives nothing of and changes nothing on an account only ${kind}`, async () => {
            const { chat, calls, rooms } = chatServer({ "@sam:chat": { ...me(), ...links } });
            rooms["!a:chat"] = { members: ["@sam:chat"], events: [{ event_id: "$1", type: "m.room.message" }] };
            const next = { ...person, subject: "the next holder", chatId: null };
            const asked = [
                chat.messages(next),
                chat.files(next),
                chat.uploaded(next, "mine"),
                chat.lock(next, true),
                chat.remove(next, true),
            ];
            await Promise.all(asked.map((one) => expect(one).rejects.toBeInstanceOf(NotTheirChatAccount)));
            expect(calls.every((c) => c.method === "get")).toBe(true);
            expect(calls.filter((c) => c.path.includes("/messages") || c.path.includes("/media"))).toEqual([]);
        });
    }

    it("still knows their account by the sign-in after their address has changed", async () => {
        const { chat, did } = chatServer({
            "@sam:chat": { ...me(), external_ids: [{ auth_provider: "oidc", external_id: "sam's sign-in" }] },
        });
        await chat.remove({ subject: "sam's sign-in", email: "new@corp.com", chatId: null }, true);
        expect(did("deactivate/@sam:chat")).toHaveLength(1);
    });

    it("closes what is shown to be theirs, leaves what only the address leads to, and does not say it is done", async () => {
        const { chat, did } = chatServer({
            "@sam:chat": {
                ...me(),
                threepids: [],
                external_ids: [{ auth_provider: "oidc", external_id: "sam's sign-in" }],
            },
            "@old:chat": { ...me(), external_ids: [] },
        });
        const sam = { subject: "sam's sign-in", email: "sam@corp.com", chatId: "@sam:chat" };
        await expect(chat.uploaded(sam, "mine")).resolves.toBe(true);
        await expect(chat.remove(sam, true)).rejects.toBeInstanceOf(NotTheirChatAccount);
        expect(did("deactivate/").map((c) => decodeURIComponent(c.path))).toEqual([
            expect.stringContaining("@sam:chat"),
        ]);
        expect(did("admin/v2/users/@old:chat").every((c) => c.method === "get")).toBe(true);
    });

    it("locks and unlocks what is shown to be theirs, and says an account only the address leads to was left", async () => {
        const { chat, did } = chatServer({
            "@sam:chat": {
                ...me(),
                threepids: [],
                external_ids: [{ auth_provider: "oidc", external_id: "sam's sign-in" }],
            },
            "@old:chat": { ...me(), external_ids: [] },
        });
        const sam = { subject: "sam's sign-in", email: "sam@corp.com", chatId: "@sam:chat" };
        await expect(chat.lock(sam, true)).rejects.toBeInstanceOf(NotTheirChatAccount);
        await expect(chat.lock(sam, false)).rejects.toBeInstanceOf(NotTheirChatAccount);
        expect(did("admin/v2/users/@sam:chat").flatMap((c) => (c.method === "put" ? [c.body] : []))).toEqual([
            { locked: true },
            { locked: false },
        ]);
        expect(did("admin/v2/users/@old:chat").every((c) => c.method === "get")).toBe(true);
    });

    it("finds an account by its sign-in when it has no address and was never written down", async () => {
        const { chat, did } = chatServer({
            "@sam:chat": {
                ...me(),
                threepids: [],
                external_ids: [{ auth_provider: "oidc", external_id: person.subject }],
            },
        });
        await chat.remove({ ...person, chatId: null, email: null }, true);
        expect(did("deactivate/@sam:chat")).toHaveLength(1);
    });

    it("closes their own account when the one written down is somebody else's, which is not touched", async () => {
        const { chat, did } = chatServer({
            "@sam:chat": me(),
            "@kim:chat": { ...me(), external_ids: [], threepids: [{ medium: "email", address: "kim@corp.com" }] },
        });
        await chat.remove({ ...person, chatId: "@kim:chat" }, true);
        expect(did("deactivate/").map((c) => decodeURIComponent(c.path))).toEqual([
            expect.stringContaining("@sam:chat"),
        ]);
        expect(did("admin/v2/users/@kim:chat").every((c) => c.method === "get")).toBe(true);
    });

    it("keeps messages when asked to", async () => {
        const { chat, did } = chatServer({ "@sam:chat": me() });
        await chat.remove(person, false);
        expect(did("admin/v1/user/@sam:chat/redact")).toEqual([]);
        expect(did("deactivate")[0]?.body).toEqual({ erase: false });
    });

    const lines = [
        {
            event_id: "$invite",
            type: "m.room.member",
            state_key: "@sam:chat",
            content: { membership: "invite", displayname: "Sam" },
        },
        {
            event_id: "$join",
            type: "m.room.member",
            state_key: "@sam:chat",
            content: { membership: "join", displayname: "Sam" },
        },
        {
            event_id: "$kim",
            type: "m.room.member",
            state_key: "@kim:chat",
            content: { membership: "join", displayname: "Kim" },
        },
        { event_id: "$leave", type: "m.room.member", state_key: "@sam:chat", content: { membership: "leave" } },
    ];

    it("has somebody who runs the room take their name off its lines, the invitation too, without coming back", async () => {
        const { chat, did, rooms } = chatServer({ "@sam:chat": me() });
        rooms["!left:chat"] = { members: ["@lee:chat", "@kim:chat"], runners: ["@kim:chat"], events: lines };
        await chat.remove(person, false);
        expect(
            did("rooms/!left:chat/redact/").map((c) => [
                decodeURIComponent(c.path).match(/redact\/(\$\w+)/)?.[1],
                c.token,
            ])
        ).toEqual([
            ["$invite", "token of @kim:chat"],
            ["$join", "token of @kim:chat"],
        ]);
        expect(did("/invite")).toEqual([]);
        // The other person's token is given up straight away
        expect(did("logout").map((c) => c.token)).toContain("token of @kim:chat");
    });

    it("goes back into a room nobody runs to take their name off it, invited by somebody still there", async () => {
        const { chat, did, rooms } = chatServer({ "@sam:chat": me() });
        rooms["!left:chat"] = {
            members: ["@kim:chat"],
            events: [
                {
                    event_id: "$join",
                    type: "m.room.member",
                    state_key: "@sam:chat",
                    content: { membership: "join", displayname: "Sam" },
                },
            ],
        };
        await chat.remove(person, false);
        expect(did("/invite").map((c) => [c.token, c.body])).toEqual([
            ["token of @kim:chat", { user_id: "@sam:chat" }],
        ]);
        expect(did("rooms/!left:chat/redact/").map((c) => [c.path.includes("join"), c.token])).toEqual([
            [true, "token of @sam:chat"],
        ]);
        expect(did("rooms/!left:chat/leave")).toHaveLength(1);
        // The other person's token is given up straight away
        expect(did("logout").map((c) => c.token)).toContain("token of @kim:chat");
    });

    it("counts a room only people from another server are in, and not one nobody is in", async () => {
        const { chat, did, rooms } = chatServer({ "@sam:chat": me() });
        const name = {
            event_id: "$join",
            type: "m.room.member",
            state_key: "@sam:chat",
            content: { membership: "join", displayname: "Sam" },
        };
        rooms["!far:chat"] = { members: [], elsewhere: 1, events: [name] };
        rooms["!empty:chat"] = { members: [], events: [name] };
        expect(await chat.remove(person, false)).toEqual({ roomsLeft: 1 });
        expect(did("rooms/!far:chat/redact/")).toEqual([]);
    });
});

describe("the chat part of Download my data", () => {
    it("gives only what they sent, room by room, without removed messages", async () => {
        const { chat, rooms, calls } = chatServer({ "@sam:chat": me() });
        rooms["!a:chat"] = {
            members: ["@kim:chat"],
            events: [
                { event_id: "1", type: "m.room.message", origin_server_ts: 0, content: { body: "hello" } },
                { event_id: "2", type: "m.room.message", content: {}, unsigned: { redacted_because: {} } },
                { event_id: "3", type: "m.reaction", content: { "m.relates_to": { key: "+1" } } },
                { event_id: "4", type: "m.room.encrypted", content: {} },
            ],
        };
        const page = await chat.messages(person);
        expect(page.next).toBeUndefined();
        expect(page.chats).toHaveLength(1);
        expect(page.chats[0].name).toBe("name of !a:chat");
        expect(page.chats[0].messages.map((m) => [m.kind, m.text])).toEqual([
            ["message", "hello"],
            ["reaction", "+1"],
            ["encrypted", undefined],
        ]);
        const asked = calls.find((c) => c.path.includes("/messages"))?.path ?? "";
        expect(decodeURIComponent(asked)).toContain('"senders":["@sam:chat"]');
    });

    it("leaves out the words of the message they answered", async () => {
        const { chat, rooms } = chatServer({ "@sam:chat": me() });
        const answer = { "m.relates_to": { "m.in_reply_to": { event_id: "$k" } } };
        rooms["!a:chat"] = {
            members: ["@kim:chat"],
            events: [
                { type: "m.room.message", content: { body: "> <@kim:chat> hers\n> more\n\nmine", ...answer } },
                { type: "m.room.message", content: { body: "> a quote of mine" } },
            ],
        };
        expect((await chat.messages(person)).chats[0].messages.map((m) => m.text)).toEqual([
            "mine",
            "> a quote of mine",
        ]);
    });

    it("stops after so many rooms and says where to go on", async () => {
        const { chat, rooms } = chatServer({ "@sam:chat": me() });
        for (let i = 0; i < 201; i++) rooms[`!${1000 + i}:chat`] = { members: [], events: [] };
        const first = await chat.messages(person);
        expect(first.next).toEqual({ room: "!1200:chat" });
        expect((await chat.messages(person, first.next)).next).toBeUndefined();
    });

    it("says it is not all there when an account that may be theirs is left out", async () => {
        // The address lookup answers with the first account carrying it: here the old one
        const { chat, rooms, calls } = chatServer({
            "@old:chat": { ...me(), external_ids: [], threepids: [{ medium: "email", address: "sam@corp.com" }] },
            "@sam:chat": me(),
        });
        rooms["!a:chat"] = {
            members: ["@kim:chat"],
            events: [{ type: "m.room.message", content: { body: "hello" } }],
        };
        const messages = await chat.messages(person);
        expect(messages.partial).toBe(true);
        expect(messages.chats).toHaveLength(1);
        const files = await chat.files(person);
        expect(files.partial).toBe(true);
        expect(files.files).toHaveLength(1);
        expect(calls.some((c) => decodeURIComponent(c.path).includes("users/@old:chat/"))).toBe(false);
    });

    it("hands out only files they uploaded", async () => {
        const { chat } = chatServer({ "@sam:chat": me() });
        expect(await chat.files(person)).toEqual({ files: [{ id: "mine", name: "cat.png", size: 3 }] });
        expect(await chat.uploaded(person, "mine")).toBe(true);
        expect(await chat.uploaded(person, "theirs")).toBe(false);
        expect(await chat.uploaded(person, "gone")).toBe(false);
    });
});

describe("a long job", () => {
    const tick = () =>
        new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });

    /** What every game server sees. */
    function shared() {
        const notes = new Map<string, JobRecord>();
        const claims = new Set<string>();
        const turns = new Map<string, TurnNote>();
        const records: JobRecords = {
            readTurn: (key, epoch) => Promise.resolve(turns.get(`${key} ${epoch}`)),
            writeTurn: (key, epoch, note) => {
                turns.set(`${key} ${epoch}`, note);
                return Promise.resolve();
            },
            claim: (key, epoch) => {
                const taken = claims.has(`${key} ${epoch}`);
                claims.add(`${key} ${epoch}`);
                return Promise.resolve(!taken);
            },
            claimed: (key, epoch) => Promise.resolve(claims.has(`${key} ${epoch}`)),
            read: (key) => Promise.resolve(notes.get(key)),
            write: (key, note) => {
                if (note) notes.set(key, note);
                else notes.delete(key);
                return Promise.resolve();
            },
        };
        const clock = { now: 1_000 };
        const secure = vi.fn((_userId: string) => Promise.resolve());
        const server = (settleMs = 0) =>
            new ChatAccountJobs(records, { beatMs: 5, staleMs: 100, settleMs, now: () => clock.now }, secure);
        return { notes, turns, records, server, clock, secure };
    }

    function held() {
        let finish = () => {};
        const work = vi.fn(
            () =>
                new Promise<void>((resolve) => {
                    finish = resolve;
                })
        );
        return { work, finish: () => finish() };
    }

    it("locks an account a stopped server left unlocked before it says how the job ended", async () => {
        const { server, notes, turns, secure } = shared();
        notes.set("a", { state: "failed", owner: "gone", beat: 1, epoch: 1, error: "away" });
        turns.set("a 1", { owed: ["@sam:chat"], left: {} });
        await expect(server().ask("a", () => Promise.resolve())).rejects.toThrow("away");
        expect(secure).toHaveBeenCalledWith("@sam:chat");
        expect(turns.get("a 1")?.owed).toEqual([]);
    });

    it("does not write an old end over what a newer turn noted while an account was being locked again", async () => {
        const { server, notes, turns, secure } = shared();
        notes.set("a", { state: "failed", owner: "gone", beat: 1, epoch: 1, error: "away" });
        turns.set("a 1", { owed: ["@sam:chat"], left: {} });
        let locked = () => {};
        secure.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    locked = resolve;
                })
        );
        const slow = server().ask("a", () => Promise.resolve());
        await tick();
        // Orbit asks again elsewhere meanwhile: told how it ended, then a new turn does it all
        const other = server();
        await expect(other.ask("a", () => Promise.resolve())).rejects.toThrow("away");
        expect(await other.ask("a", () => Promise.resolve({ roomsLeft: 2 }))).toBe("working");
        await tick();
        expect(notes.get("a")?.state).toBe("done");
        locked();
        await expect(slow).rejects.toThrow("away");
        expect(await other.ask("a", () => Promise.resolve())).toEqual({ roomsLeft: 2 });
    });

    it("still says how many rooms show their name when the answer was lost and the job is asked again", async () => {
        const jobs = shared().server();
        expect(await jobs.ask("a", () => Promise.resolve({ roomsLeft: 2 }))).toBe("working");
        await tick();
        expect(await jobs.ask("a", () => Promise.resolve())).toEqual({ roomsLeft: 2 });
        // Orbit never heard that: asked again, the turn finds the account closed and counts nothing
        expect(await jobs.ask("a", () => Promise.resolve({ roomsLeft: 0 }))).toBe("working");
        await tick();
        expect(await jobs.ask("a", () => Promise.resolve())).toEqual({ roomsLeft: 2 });
    });

    it("says with done how many rooms still show their name", async () => {
        const jobs = shared().server();
        expect(await jobs.ask("a", () => Promise.resolve({ roomsLeft: 2 }))).toBe("working");
        await tick();
        expect(await jobs.ask("a", () => Promise.resolve())).toEqual({ roomsLeft: 2 });
    });

    it("is working until it finishes, then says so once", async () => {
        const jobs = shared().server();
        const { work, finish } = held();
        expect(await jobs.ask("a", work)).toBe("working");
        expect(await jobs.ask("a", work)).toBe("working");
        finish();
        await tick();
        expect(await jobs.ask("a", work)).toBe("done");
        expect(work).toHaveBeenCalledTimes(1);
    });

    it("is done by one game server, and another one says what became of it", async () => {
        const { server } = shared();
        const [first, second] = [server(), server()];
        const one = held();
        const other = held();
        expect(await first.ask("a", one.work)).toBe("working");
        expect(await second.ask("a", other.work)).toBe("working");
        one.finish();
        await tick();
        expect(await second.ask("a", other.work)).toBe("done");
        expect(other.work).not.toHaveBeenCalled();
    });

    it("is started once when two servers are asked at the same moment", async () => {
        const { server } = shared();
        const work = held().work;
        await Promise.all([server().ask("a", work), server().ask("a", work)]);
        expect(work).toHaveBeenCalledTimes(1);
    });

    it("is started once when the second server looked before the first had noted it, and noted its own after", async () => {
        const { server, records, notes } = shared();
        const { work, finish } = held();
        let late = () => {};
        await server(30).ask("a", work);
        // The second one read "nobody" before that, and its note takes longer
        let looked = false;
        records.read = (key) => {
            const found = looked ? notes.get(key) : undefined;
            looked = true;
            return Promise.resolve(found);
        };
        records.write = (key, note) =>
            new Promise<void>((resolve) => {
                late = () => {
                    if (note) notes.set(key, note);
                    resolve();
                };
            });
        const second = server(30).ask("a", work);
        await tick();
        late();
        expect(await second).toBe("working");
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 80);
        });
        expect(work).toHaveBeenCalledTimes(1);
        finish();
        await tick();
    });

    it("leaves the note alone once another server has taken the job over", async () => {
        const { server, notes, clock } = shared();
        const { work, finish } = held();
        await server().ask("a", work);
        await tick();
        const theirs: JobRecord = { state: "working", owner: "other", beat: clock.now, started: true };
        notes.set("a", theirs);
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });
        finish();
        await tick();
        expect(notes.get("a")).toEqual(theirs);
    });

    it("keeps its note when a claim that never started lands on it", async () => {
        const { server, notes, clock } = shared();
        const { work, finish } = held();
        await server().ask("a", work);
        await tick();
        notes.set("a", { state: "working", owner: "late", beat: clock.now });
        finish();
        await tick();
        expect(notes.get("a")).toMatchObject({ state: "done" });
    });

    it("does not answer a later request with an end it could not note", async () => {
        const { server, records, notes } = shared();
        const write = records.write.bind(records);
        const jobs = server();
        const { work, finish } = held();
        await jobs.ask("a", work);
        await tick();
        records.write = () => Promise.reject(new Error("down"));
        finish();
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });
        records.write = write;
        // Another server did it over and said so: only the count of turns is left, and this is a new request
        notes.set("a", { owner: "other", beat: 1, epoch: 2 });
        expect(await jobs.ask("a", work)).toBe("working");
        expect(work).toHaveBeenCalledTimes(2);
        finish();
        await tick();
    });

    it("is not started on a claim that took longer to note than others wait", async () => {
        const { server, records, clock } = shared();
        const write = records.write.bind(records);
        records.write = (key, note) => {
            clock.now += 31;
            return write(key, note);
        };
        const { work } = held();
        await expect(server(30).ask("a", work)).rejects.toThrow("too slow");
        expect(work).not.toHaveBeenCalled();
    });

    it("refuses the work of a server another has taken the job over from, however quiet the first one was", async () => {
        const { server, clock } = shared();
        const guards: RemovalGuard[] = [];
        const work = held().work;
        const keep = (guard: RemovalGuard) => {
            guards.push(guard);
            return work();
        };
        await server().ask("a", keep);
        await tick();
        await expect(guards[0].check()).resolves.toBeUndefined();
        // Past the time after which a quiet one is taken over, its work still running
        clock.now += 120_001;
        const other = server();
        await other.ask("a", keep);
        await tick();
        expect(guards).toHaveLength(2);
        await expect(guards[0].check()).rejects.toThrow("taken this job over");
        await expect(guards[0].owe("@sam:chat")).rejects.toThrow("taken this job over");
        await expect(guards[1].check()).resolves.toBeUndefined();
    });

    it("finishes and says so when an earlier turn's note lands late over its own", async () => {
        const { server, notes, turns, clock } = shared();
        const first = held();
        await server().ask("a", first.work);
        await tick();
        const late = notes.get("a");
        clock.now += 120_001;
        const other = server();
        const guards: RemovalGuard[] = [];
        const second = held();
        const work = (guard: RemovalGuard) => {
            guards.push(guard);
            return second.work();
        };
        await other.ask("a", work);
        await tick();
        if (late) notes.set("a", { ...late, beat: clock.now });
        await expect(guards[0].owe("@sam:chat")).resolves.toBeUndefined();
        expect(turns.get("a 2")?.owed).toEqual(["@sam:chat"]);
        await guards[0].paid("@sam:chat");
        second.finish();
        await tick();
        expect(await other.ask("a", work)).toBe("done");
    });

    it("locks what a newer turn left unlocked though an older server's note landed over the newer one's", async () => {
        const { server, notes, turns, clock, secure } = shared();
        const guards: RemovalGuard[] = [];
        const work = (guard: RemovalGuard) => {
            guards.push(guard);
            return held().work();
        };
        await server().ask("a", work);
        await tick();
        const late = notes.get("a");
        clock.now += 120_001;
        await server().ask("a", work);
        await tick();
        await guards[1].owe("@sam:chat");
        // The first server's note, on its way since before it was taken over, lands on the newer one's
        if (late) notes.set("a", { ...late, beat: clock.now });
        await expect(guards[0].owe("@kim:chat")).rejects.toThrow("taken this job over");
        expect(turns.get("a 2")?.owed).toEqual(["@sam:chat"]);
        // Both stop. The next one to be asked still knows, once it has passed over the turn the old note does not show
        clock.now += 120_001;
        const next = server();
        await next.ask("a", () => Promise.resolve());
        clock.now += 100;
        await next.ask("a", () => Promise.resolve());
        await tick();
        expect(secure).toHaveBeenCalledWith("@sam:chat");
        expect(secure).not.toHaveBeenCalledWith("@kim:chat");
    });

    it("still says how many rooms show a closed account when the server stopped before it could answer", async () => {
        const { server, clock } = shared();
        await server().ask("a", async (guard) => {
            await guard.left("@sam:chat", 2);
            // Never comes back: the server stopped here
            await new Promise<void>(() => {});
        });
        await tick();
        clock.now += 120_001;
        const other = server();
        // A second account, and the first one closed already
        await other.ask("a", async (guard) => {
            await guard.left("@kim:chat", 1);
            return { roomsLeft: 1 };
        });
        await tick();
        expect(await other.ask("a", () => Promise.resolve())).toEqual({ roomsLeft: 3 });
    });

    it("starts again where an old failure landed late over the note of a newer turn whose server then stopped", async () => {
        const { server, notes, turns, records, clock } = shared();
        await records.claim("a", 1);
        await records.claim("a", 2);
        turns.set("a 2", { owed: ["@sam:chat"], left: {} });
        notes.set("a", { state: "failed", owner: "slow", beat: clock.now, epoch: 1, error: "away" });
        const next = server();
        const work = vi.fn(() => Promise.resolve());
        // The newer turn may still be at it: what the older one said is not how the job ended
        expect(await next.ask("a", work)).toBe("working");
        clock.now += 101;
        expect(await next.ask("a", work)).toBe("working");
        clock.now += 101;
        expect(await next.ask("a", work)).toBe("working");
        await tick();
        expect(work).toHaveBeenCalledTimes(1);
        expect(await next.ask("a", work)).toBe("done");
    });

    it("leaves no chat ID behind in any turn's note once the removal is done", async () => {
        const { server, turns, clock } = shared();
        await server().ask("a", async (guard) => {
            await guard.owe("@sam:chat");
            // Never comes back: the server stopped here
            await new Promise<void>(() => {});
        });
        await tick();
        clock.now += 120_001;
        const other = server();
        await other.ask("a", async (guard) => {
            await guard.left("@sam:chat", 1);
        });
        await tick();
        expect(turns.get("a 1")?.owed).toEqual(["@sam:chat"]);
        expect(await other.ask("a", () => Promise.resolve())).toEqual({ roomsLeft: 1 });
        expect([...turns.values()]).toEqual([
            { owed: [], left: {} },
            { owed: [], left: {} },
        ]);
    });

    it("lets only one of two servers that saw the same quiet job take it over", async () => {
        const { server, notes, clock } = shared();
        notes.set("a", { state: "working", owner: "gone", beat: clock.now, epoch: 1 });
        clock.now += 1_000;
        const work = held().work;
        await Promise.all([server().ask("a", work), server().ask("a", work)]);
        await tick();
        expect(work).toHaveBeenCalledTimes(1);
    });

    it("passes over a turn whose taker stopped before noting it, after as long as a quiet job", async () => {
        const { server, records, clock } = shared();
        await records.claim("a", 1);
        const { work } = held();
        const jobs = server();
        expect(await jobs.ask("a", work)).toBe("working");
        clock.now += 99;
        expect(await jobs.ask("a", work)).toBe("working");
        expect(work).not.toHaveBeenCalled();
        clock.now += 1;
        await jobs.ask("a", work);
        await tick();
        expect(work).toHaveBeenCalledTimes(1);
    });

    it("notes an account as owed a lock before the work goes on, and clears it once it is locked or closed", async () => {
        const { server, turns, secure } = shared();
        let seen: string[] | undefined;
        await server().ask("a", async (guard) => {
            await guard.owe("@sam:chat");
            seen = turns.get("a 1")?.owed;
            await guard.paid("@sam:chat");
        });
        await tick();
        expect(seen).toEqual(["@sam:chat"]);
        expect(turns.get("a 1")?.owed).toEqual([]);
        expect(secure).not.toHaveBeenCalled();
    });

    it("keeps a lock it could not give back, and keeps trying until it can", async () => {
        const { server, notes, turns, records, secure } = shared();
        secure.mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down"));
        const jobs = new ChatAccountJobs(records, { beatMs: 5, staleMs: 20, settleMs: 0, now: () => 1_000 }, secure);
        await jobs.ask("a", async (guard) => {
            await guard.owe("@sam:chat");
            throw new Error("the chat server is away");
        });
        await tick();
        expect(notes.get("a")).toMatchObject({ state: "failed" });
        expect(turns.get("a 1")?.owed).toEqual(["@sam:chat"]);
        // Said to whoever asks, and still noted
        await expect(server().ask("a", () => Promise.resolve())).rejects.toThrow("away");
        expect(turns.get("a 1")?.owed).toEqual(["@sam:chat"]);
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 80);
        });
        expect(secure).toHaveBeenCalledTimes(3);
        expect(turns.get("a 1")?.owed).toEqual([]);
    });

    it("keeps trying a lock left by a server that has restarted since it said the removal failed", async () => {
        const { server, notes, turns, secure } = shared();
        notes.set("a", { state: "failed", owner: "gone", beat: 0, epoch: 1, error: "the chat server is away" });
        turns.set("a 1", { owed: ["@sam:chat"], left: {} });
        // Not there yet when the next ask comes, back a moment later
        secure.mockRejectedValueOnce(new Error("down"));
        await expect(server().ask("a", () => Promise.resolve())).rejects.toThrow("away");
        expect(turns.get("a 1")?.owed).toEqual(["@sam:chat"]);
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 250);
        });
        expect(secure).toHaveBeenCalledTimes(2);
        expect(turns.get("a 1")?.owed).toEqual([]);
    });

    it("locks what a server that stopped half way left unlocked, before it does anything else", async () => {
        const { server, notes, turns, secure, clock } = shared();
        notes.set("a", { state: "working", owner: "gone", beat: clock.now, epoch: 1 });
        turns.set("a 1", { owed: ["@sam:chat"], left: {} });
        clock.now += 1_000;
        const order: string[] = [];
        secure.mockImplementation((userId) => {
            order.push(`lock ${userId}`);
            return Promise.resolve();
        });
        await server().ask("a", () => {
            order.push("work");
            return Promise.resolve();
        });
        await tick();
        expect(order).toEqual(["lock @sam:chat", "work"]);
        expect(turns.get("a 2")?.owed).toEqual([]);
    });

    it("does not repeat finished work whose end the chat server would not take", async () => {
        const { server, records } = shared();
        const write = records.write.bind(records);
        const jobs = server();
        const { work, finish } = held();
        await jobs.ask("a", work);
        await tick();
        records.write = () => Promise.reject(new Error("down"));
        finish();
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });
        // Still down when Orbit asks: the end is not lost with that ask
        await expect(jobs.ask("a", work)).rejects.toThrow("down");
        records.write = write;
        expect(await jobs.ask("a", work)).toBe("done");
        expect(work).toHaveBeenCalledTimes(1);
    });

    it("is taken over once the server doing it has gone quiet, and not before", async () => {
        const { server, notes, clock } = shared();
        notes.set("a", { state: "working", owner: "gone", beat: clock.now });
        const { work } = held();
        const jobs = server();
        clock.now += 99;
        expect(await jobs.ask("a", work)).toBe("working");
        expect(work).not.toHaveBeenCalled();
        clock.now += 1;
        expect(await jobs.ask("a", work)).toBe("working");
        expect(work).toHaveBeenCalledTimes(1);
    });

    it("says it is still at it while it runs", async () => {
        const { server, notes, clock } = shared();
        const { work, finish } = held();
        await server().ask("a", work);
        clock.now += 1_000;
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });
        expect(notes.get("a")).toMatchObject({ state: "working", beat: clock.now });
        finish();
        await tick();
    });

    it("hands on a failure to whichever server is asked, and can be asked again", async () => {
        const { server } = shared();
        const [first, second] = [server(), server()];
        await first.ask("a", () => Promise.reject(new Error("down")));
        await first.ask("b", () => Promise.reject(new NotTheirChatAccount()));
        await tick();
        await expect(second.ask("a", () => Promise.resolve())).rejects.toThrow("down");
        await expect(second.ask("b", () => Promise.resolve())).rejects.toBeInstanceOf(NotTheirChatAccount);
        expect(await second.ask("a", () => Promise.resolve())).toBe("working");
    });

    it("is noted on the chat server, under a key that does not show whose it is", async () => {
        const kept = new Map<string, unknown>();
        const call: ChatServerCall = (method, path, body) => {
            if (path.endsWith("whoami")) return Promise.resolve({ status: 200, data: { user_id: "@admin:chat" } });
            if (method === "put") kept.set(path, body);
            const found = kept.get(path);
            return Promise.resolve({ status: found ? 200 : 404, data: found ?? {} });
        };
        const records = chatJobRecords(call);
        const key = JSON.stringify(["erase", "sam@corp.com", 5]);
        const note = "account_data";
        expect(await records.read(key)).toBeUndefined();
        await records.write(key, { state: "done", owner: "me", beat: 1 });
        expect(await records.read(key)).toEqual({ state: "done", owner: "me", beat: 1 });
        await records.write(key, undefined);
        expect(await records.read(key)).toBeUndefined();
        const [path] = [...kept.keys()].filter((one) => one.includes(note));
        expect(decodeURIComponent(path)).toMatch(
            /^_matrix\/client\/v3\/user\/@admin:chat\/account_data\/universe\.chat_removal\.[0-9a-f]{64}$/
        );
    });

    it("takes a turn at a job by a name only one can give to a room, in a private room made once", async () => {
        const aliases = new Map<string, string>();
        const made: unknown[] = [];
        const call: ChatServerCall = (method, path, body) => {
            const url = decodeURIComponent(path);
            const ok = (data: unknown) => Promise.resolve({ status: 200, data });
            const no = (status: number) => Promise.resolve({ status, data: {} });
            if (url.endsWith("whoami")) return ok({ user_id: "@admin:chat" });
            if (url.endsWith("createRoom")) {
                made.push(body);
                aliases.set("#universe-removal-claims:chat", "!claims:chat");
                return ok({ room_id: "!claims:chat" });
            }
            const name = url.split("/directory/room/")[1];
            if (method === "get") return aliases.has(name) ? ok({ room_id: aliases.get(name) }) : no(404);
            if (aliases.has(name)) return no(409);
            aliases.set(name, (body as { room_id: string }).room_id);
            return ok({});
        };
        const records = chatJobRecords(call);
        const key = JSON.stringify(["erase", "sam@corp.com", 5]);
        expect(await records.claimed(key, 1)).toBe(false);
        expect(await records.claim(key, 1)).toBe(true);
        expect(await chatJobRecords(call).claim(key, 1)).toBe(false);
        expect(await records.claimed(key, 1)).toBe(true);
        expect(await records.claim(key, 2)).toBe(true);
        expect(made).toHaveLength(1);
        expect(made[0]).toMatchObject({ preset: "private_chat" });
        expect([...aliases.keys()].join()).not.toContain("sam");
    });

    it("asks once more when the room for claims is not ready yet", async () => {
        let puts = 0;
        const records = chatJobRecords((method, url) => {
            if (url.endsWith("whoami")) return Promise.resolve({ status: 200, data: { user_id: "@admin:chat" } });
            if (method === "get") return Promise.resolve({ status: 200, data: { room_id: "!claims:chat" } });
            puts += 1;
            return Promise.resolve({ status: puts === 1 ? 400 : 200, data: {} });
        });
        await expect(records.claim("a", 1)).resolves.toBe(true);
        expect(puts).toBe(2);
    });
});

describe("a file a Brick keeps, asked for by where it is kept", () => {
    const stored = { bucket: "refs", fileId: "0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f.png" };
    const end = `chat-file/refs/${stored.fileId}`;

    it("is fetched from the uploader, whether its address is whole or relative to the game", () => {
        expect(storedFileLink(stored, "https://up.example/uploader", "https://game.example")).toBe(
            `https://up.example/uploader/${end}`
        );
        expect(storedFileLink(stored, "/uploader/", "https://game.example")).toBe(
            `https://game.example/uploader/${end}`
        );
        expect(storedFileLink(stored, "http://uploader:8080", "")).toBe(`http://uploader:8080/${end}`);
    });
});
