import { describe, expect, it } from "vitest";
import {
    ChatAccountJobs,
    ChatAccounts,
    NotTheirChatAccount,
    storedFileLink,
} from "../../src/pusher/services/ChatAccounts";
import type { ChatServerCall } from "../../src/pusher/services/ChatAccounts";

/** A small stand-in for the chat server. The steps were also run against a real Synapse 1.140.0. */
function chatServer(users: Record<string, Record<string, unknown>>) {
    const calls: { method: string; path: string; body?: unknown; token?: string }[] = [];
    const rooms: Record<
        string,
        { members: string[]; events: Record<string, unknown>[]; openToAll?: boolean; runners?: string[] }
    > = {};
    const joined = new Map<string, Set<string>>();
    const call: ChatServerCall = (method, path, body, token) => {
        calls.push({ method, path, body, token });
        const url = decodeURIComponent(path.split("?")[0]);
        const ok = (data: unknown) => Promise.resolve({ status: 200, data });
        const no = (status: number) => Promise.resolve({ status, data: {} });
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
            return ok({ flows: [{ type: "m.login.sso", identity_providers: [{ id: "oidc" }] }] });
        }
        if ((match = url.match(/admin\/v1\/auth_providers\/oidc\/users\/(.+)$/))) {
            const found = Object.entries(users).find(([, user]) =>
                (user.external_ids as { external_id: string }[]).some((link) => link.external_id === match?.[1])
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
                    name: `name of ${id}`,
                })),
            });
        }
        if ((match = url.match(/admin\/v1\/rooms\/([^/]+)\/members$/))) return ok({ members: rooms[match[1]].members });
        if ((match = url.match(/admin\/v1\/rooms\/([^/]+)\/state$/))) {
            const users = Object.fromEntries((rooms[match[1]].runners ?? []).map((runner) => [runner, 100]));
            return ok({ state: [{ type: "m.room.power_levels", content: { users } }] });
        }
        if ((match = url.match(/admin\/v1\/rooms\/([^/]+)\/messages$/))) return ok({ chunk: rooms[match[1]].events });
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
    return { chat, calls, did, rooms, joined };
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

    it("locks and unlocks", async () => {
        const { chat, did } = chatServer({ "@sam:chat": me() });
        await chat.lock(person, true);
        await chat.lock(person, false);
        expect(did("admin/v2/users/@sam:chat").flatMap((c) => (c.method === "put" ? [c.body] : []))).toEqual([
            { locked: true },
            { locked: false },
        ]);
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

    it("hands out only files they uploaded", async () => {
        const { chat } = chatServer({ "@sam:chat": me() });
        expect(await chat.files(person)).toEqual([{ id: "mine", name: "cat.png", size: 3 }]);
        expect(await chat.uploaded(person, "mine")).toBe(true);
        expect(await chat.uploaded(person, "theirs")).toBe(false);
        expect(await chat.uploaded(person, "gone")).toBe(false);
    });
});

describe("a long job", () => {
    it("is working until it finishes, then says so once", async () => {
        const jobs = new ChatAccountJobs();
        let finish = () => {};
        const work = () =>
            new Promise<void>((resolve) => {
                finish = resolve;
            });
        expect(jobs.ask("a", work)).toBe("working");
        expect(jobs.ask("a", work)).toBe("working");
        finish();
        await new Promise((resolve) => {
            setTimeout(resolve, 0);
        });
        expect(jobs.ask("a", work)).toBe("done");
    });

    it("hands on a failure, and can be asked again", async () => {
        const jobs = new ChatAccountJobs();
        jobs.ask("a", () => Promise.reject(new Error("down")));
        await new Promise((resolve) => {
            setTimeout(resolve, 0);
        });
        expect(() => jobs.ask("a", () => Promise.resolve())).toThrow("down");
        expect(jobs.ask("a", () => Promise.resolve())).toBe("working");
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
