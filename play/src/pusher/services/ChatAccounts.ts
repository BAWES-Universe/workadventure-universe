/* eslint-disable no-await-in-loop -- one call at a time on purpose: the chat server is shared with everyone chatting */
/**
 * The chat side of deleting an account (Orbit #509): lock it while the person can still change their mind, and at the end
 * close it on the chat server. Orbit asks, the game server does it, because the chat server's admin sign-in lives here.
 *
 * "Erase" takes what they sent, in every room, with its files. "Keep" leaves what they sent and takes their name and
 * picture. Both take their name off the lines that say they joined, also in rooms they had left, close the account, and
 * cut the link to their sign-in, so signing in later starts a new, empty chat account.
 *
 * Every step can be run again: a run that stops half way is finished by the next one.
 */

export interface ChatPerson {
    /** The sign-in subject: what the chat server knows them by when they sign in. */
    subject: string;
    email?: string | null;
    /** The chat ID the game last checked for them. */
    chatId?: string | null;
    /** An account made after this moment (ms) is somebody starting again, and is left alone. */
    createdBefore?: number;
}

/** One call to the chat server: as its admin, or with the token given. Only a network fault throws. */
export type ChatServerCall = (
    method: "get" | "post" | "put" | "delete",
    path: string,
    body?: unknown,
    token?: string
) => Promise<{ status: number; data: unknown }>;

interface Account {
    name: string;
    deactivated: boolean;
    externalIds: { auth_provider: string; external_id: string }[];
}

interface Room {
    id: string;
    localMembers: number;
    name: string;
    encrypted: boolean;
}

interface ChatEvent {
    event_id: string;
    type: string;
    content: {
        membership?: string;
        displayname?: string;
        avatar_url?: string;
        body?: unknown;
        url?: unknown;
        "m.relates_to"?: { key?: unknown };
    };
    unsigned?: { redacted_because?: unknown };
}

/** Where a page of what they sent stops, and the next begins. */
export interface MessageCursor {
    room: string;
    from?: string;
}

export interface SentMessage {
    at: string;
    /** "message", "reaction", "sticker", or "encrypted" (which cannot be read). */
    kind: string;
    text?: string;
    /** A file that was sent as a web link rather than kept by the chat server. */
    link?: string;
}

export interface SentFile {
    id: string;
    name: string;
    size: number;
}

/** About this many messages in one page. */
const MESSAGES_PER_PAGE = 1000;
/** Rooms looked through for one page at most, so one request never walks the whole server. */
const ROOMS_PER_PAGE = 200;
const SENT_TYPES = ["m.room.message", "m.sticker", "m.reaction", "m.room.encrypted"];

/** The account recorded for them cannot be shown to be theirs, so nothing of it is touched. */
export class NotTheirChatAccount extends Error {
    constructor() {
        super("The chat account recorded for this person could not be checked as theirs");
    }
}

const PAGE = 500;
/** More than anyone has sent in one room: the chat server's own limit is 1000. */
const EVERY_EVENT = 1_000_000;
const REDACT_GIVE_UP_MS = 60 * 60_000;

const encode = encodeURIComponent;
const record = (value: unknown): Record<string, unknown> =>
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const sameEmail = (a: unknown, b: string | null | undefined): boolean =>
    typeof a === "string" && !!b && a.toLowerCase() === b.toLowerCase();

function sentMessage(event: {
    type: string;
    origin_server_ts?: number;
    content: { body?: unknown; url?: unknown; "m.relates_to"?: { key?: unknown } };
}): SentMessage {
    const at = new Date(event.origin_server_ts ?? 0).toISOString();
    if (event.type === "m.room.encrypted") return { at, kind: "encrypted" };
    if (event.type === "m.reaction") {
        const key = event.content["m.relates_to"]?.key;
        return { at, kind: "reaction", text: typeof key === "string" ? key : "" };
    }
    const text = typeof event.content.body === "string" ? event.content.body : "";
    const url = event.content.url;
    const link = typeof url === "string" && url.startsWith("https://") ? { link: url } : {};
    return { at, kind: event.type === "m.sticker" ? "sticker" : "message", text, ...link };
}

export class ChatAccounts {
    private transaction = 0;

    constructor(
        private readonly call: ChatServerCall,
        private readonly domain: string,
        private readonly options: { pollMs: number; now: () => number } = { pollMs: 2000, now: () => Date.now() }
    ) {}

    async lock(person: ChatPerson, locked: boolean): Promise<void> {
        for (const account of await this.accountsOf(person)) {
            if (!account.deactivated) await this.setLocked(account.name, locked);
        }
    }

    async remove(person: ChatPerson, erase: boolean): Promise<void> {
        for (const account of await this.accountsOf(person)) {
            if (!account.deactivated) await this.close(account.name, erase);
            await this.unlink(account);
        }
    }

    /** What they sent, room by room, for "Download my data". Only what they wrote themselves. */
    async messages(
        person: ChatPerson,
        cursor?: MessageCursor
    ): Promise<{ chats: { id: string; name: string; messages: SentMessage[] }[]; next?: MessageCursor }> {
        const senders = (await this.accountsOf(person)).map((account) => account.name);
        const chats: { id: string; name: string; messages: SentMessage[] }[] = [];
        if (senders.length === 0) return { chats };
        const filter = encode(JSON.stringify({ senders, types: SENT_TYPES }));
        const rooms = (await this.rooms()).sort((a, b) => (a.id < b.id ? -1 : 1));
        let count = 0;
        let looked = 0;
        for (const room of rooms) {
            if (cursor && room.id < cursor.room) continue;
            if (looked++ >= ROOMS_PER_PAGE) return { chats, next: { room: room.id } };
            let from = room.id === cursor?.room ? cursor.from : undefined;
            const messages: SentMessage[] = [];
            const close = () => {
                if (messages.length > 0) chats.push({ id: room.id, name: room.name, messages });
            };
            for (;;) {
                if (count >= MESSAGES_PER_PAGE) {
                    close();
                    return { chats, next: { room: room.id, ...(from ? { from } : {}) } };
                }
                const page = await this.expect(
                    "get",
                    `_synapse/admin/v1/rooms/${encode(room.id)}/messages?dir=f&limit=100&filter=${filter}` +
                        (from ? `&from=${encode(from)}` : "")
                );
                const chunk = list(page.chunk) as (ChatEvent & { origin_server_ts?: number })[];
                for (const event of chunk) {
                    if (event.unsigned?.redacted_because) continue;
                    messages.push(sentMessage(event));
                    count += 1;
                }
                if (chunk.length === 0 || typeof page.end !== "string" || page.end === from) break;
                from = page.end;
            }
            close();
        }
        return { chats };
    }

    /** The files they uploaded to chats. */
    async files(person: ChatPerson): Promise<SentFile[]> {
        const files: SentFile[] = [];
        for (const account of await this.accountsOf(person)) {
            let from: unknown = 0;
            while (from !== undefined) {
                const page: Record<string, unknown> = await this.expect(
                    "get",
                    `_synapse/admin/v1/users/${encode(account.name)}/media?limit=1000&from=${Number(from)}`
                );
                for (const media of list(page.media).map(record)) {
                    files.push({
                        id: String(media.media_id),
                        name: typeof media.upload_name === "string" ? media.upload_name : "",
                        size: Number(media.media_length) || 0,
                    });
                }
                from = page.next_token;
            }
        }
        return files;
    }

    /** Whether this file is one they uploaded: the only kind handed out. */
    async uploaded(person: ChatPerson, fileId: string): Promise<boolean> {
        const accounts = await this.accountsOf(person);
        const answer = await this.call("get", `_synapse/admin/v1/media/${encode(this.domain)}/${encode(fileId)}`);
        if (answer.status === 404) return false;
        if (answer.status !== 200) throw new Error(`Looking up a file answered ${answer.status}`);
        const owner = record(record(answer.data).media_info).user_id;
        return accounts.some((account) => account.name === owner);
    }

    /** Only accounts the chat server itself ties to this sign-in or address. */
    private async accountsOf(person: ChatPerson): Promise<Account[]> {
        const ids = new Set<string>();
        const recorded = person.chatId?.endsWith(`:${this.domain}`) ? person.chatId : undefined;
        if (recorded) ids.add(recorded);
        if (person.email) {
            const found = await this.call(
                "get",
                `_synapse/admin/v1/threepid/email/users/${encode(person.email.toLowerCase())}`
            );
            const userId = record(found.data).user_id;
            if (found.status === 200 && typeof userId === "string") ids.add(userId);
            else if (found.status !== 404) throw new Error(`Looking up the address answered ${found.status}`);
        }

        const accounts: Account[] = [];
        for (const id of ids) {
            const answer = await this.call("get", `_synapse/admin/v2/users/${encode(id)}`);
            if (answer.status === 404) continue;
            if (answer.status !== 200) throw new Error(`Looking up the account answered ${answer.status}`);
            const user = record(answer.data);
            // creation_ts is in seconds
            if (person.createdBefore && Number(user.creation_ts) * 1000 > person.createdBefore) continue;
            const externalIds = list(user.external_ids) as Account["externalIds"];
            const threepids = list(user.threepids).map(record);
            const theirs =
                externalIds.some(
                    (link) => link.external_id === person.subject || sameEmail(link.external_id, person.email)
                ) || threepids.some((threepid) => sameEmail(threepid.address, person.email));
            const deactivated = user.deactivated === true || user.deactivated === 1;
            if (theirs) {
                // Never the server's own admin or a Brick's account
                if (user.admin || user.appservice_id) throw new NotTheirChatAccount();
                accounts.push({ name: id, deactivated, externalIds });
            } else if (id === recorded && !(deactivated && externalIds.length === 0 && threepids.length === 0)) {
                // (A closed account with no links left is one an earlier run finished)
                throw new NotTheirChatAccount();
            }
        }
        return accounts;
    }

    private async expect(
        method: "get" | "post" | "put" | "delete",
        path: string,
        body?: unknown,
        token?: string
    ): Promise<Record<string, unknown>> {
        const answer = await this.call(method, path, body, token);
        if (answer.status !== 200) {
            // The path holds chat IDs, which hold part of an address: only the kind of call is logged
            throw new Error(`The chat server answered ${answer.status} to ${method} ${path.split("/")[3] ?? ""}`);
        }
        return record(answer.data);
    }

    private async setLocked(userId: string, locked: boolean): Promise<void> {
        await this.expect("put", `_synapse/admin/v2/users/${encode(userId)}`, { locked });
    }

    private async close(userId: string, erase: boolean): Promise<void> {
        await this.setLocked(userId, true);
        const failed = erase ? await this.redactEverything(userId) : 0;

        // A locked account cannot act, and the last steps are taken as the account itself
        await this.setLocked(userId, false);
        try {
            await this.expect("post", `_synapse/admin/v1/users/${encode(userId)}/override_ratelimit`, {
                messages_per_second: 0,
                burst_count: 0,
            });
            const login = await this.expect("post", `_synapse/admin/v1/users/${encode(userId)}/login`, {
                valid_until_ms: this.options.now() + 6 * 60 * 60_000,
            });
            const token = String(login.access_token);
            try {
                const pictures = new Set<string>();
                const profile = await this.call("get", `_matrix/client/v3/profile/${encode(userId)}`);
                const picture = record(profile.data).avatar_url;
                if (typeof picture === "string") pictures.add(picture);
                const path = `_matrix/client/v3/profile/${encode(userId)}`;
                await this.expect("put", `${path}/displayname`, { displayname: "" }, token);
                await this.expect("put", `${path}/avatar_url`, { avatar_url: "" }, token);
                await this.sweep(userId, token, erase, pictures);
                await this.removeFiles(userId, erase, pictures);
            } finally {
                await this.call("post", "_matrix/client/v3/logout", {}, token);
            }
            if (failed > 0) throw new Error(`${failed} messages could not be erased`);
        } catch (error) {
            await this.setLocked(userId, true).catch(() => {});
            throw error;
        }
        await this.expect("post", `_synapse/admin/v1/deactivate/${encode(userId)}`, { erase });
    }

    private async rooms(): Promise<Room[]> {
        const rooms: Room[] = [];
        let from: unknown = 0;
        while (from !== undefined) {
            const page: Record<string, unknown> = await this.expect(
                "get",
                `_synapse/admin/v1/rooms?limit=${PAGE}&from=${Number(from)}`
            );
            for (const room of list(page.rooms).map(record)) {
                rooms.push({
                    id: String(room.room_id),
                    localMembers: Number(room.joined_local_members),
                    name: typeof room.name === "string" ? room.name : "",
                    encrypted: typeof room.encryption === "string",
                });
            }
            from = page.next_batch;
        }
        return rooms;
    }

    /** The chat server's own "redact everything they sent", in every room it has, also ones they left. */
    private async redactEverything(userId: string): Promise<number> {
        const rooms = (await this.rooms()).map((room) => room.id);
        if (rooms.length === 0) return 0;
        const started = await this.expect("post", `_synapse/admin/v1/user/${encode(userId)}/redact`, {
            rooms,
            limit: EVERY_EVENT,
        });
        const giveUp = this.options.now() + REDACT_GIVE_UP_MS;
        for (;;) {
            const status = await this.expect(
                "get",
                `_synapse/admin/v1/user/redact_status/${encode(String(started.redact_id))}`
            );
            if (status.status === "complete") return Object.keys(record(status.failed_redactions)).length;
            if (status.status === "failed") throw new Error("The chat server could not erase the messages");
            if (this.options.now() > giveUp) throw new Error("Erasing the messages is taking too long");
            await new Promise<void>((resolve) => {
                setTimeout(resolve, this.options.pollMs);
            });
        }
    }

    /**
     * What "redact everything" leaves: their name and picture on join lines, and (for "erase") reactions and stickers.
     * Only they, or somebody running the room, can take those back, so in a room they left they go back in for a moment.
     */
    private async sweep(userId: string, token: string, erase: boolean, pictures: Set<string>): Promise<void> {
        const own = await this.expect("get", "_matrix/client/v3/joined_rooms", undefined, token);
        const stillIn = new Set(list(own.joined_rooms));
        let unreachable = 0;

        for (const room of await this.rooms()) {
            const events = await this.leftovers(room.id, userId, erase, pictures);
            if (events.length === 0) continue;
            if (stillIn.has(room.id)) {
                await this.redact(room.id, events, token);
                continue;
            }
            // Nobody left to see it
            if (room.localMembers === 0) continue;

            if (!(await this.comeBack(room.id, userId, token))) {
                unreachable += 1;
                continue;
            }
            const path = encode(room.id);
            try {
                await this.redact(room.id, events, token);
            } finally {
                await this.call("post", `_matrix/client/v3/rooms/${path}/leave`, {}, token);
            }
        }
        if (unreachable > 0) {
            console.warn(
                `Closing a chat account: ${unreachable} room(s) they had left could not be entered to clean up`
            );
        }
    }

    /** Joins a room they left: straight in where anyone may, else after somebody still in it invites them. */
    private async comeBack(roomId: string, userId: string, token: string): Promise<boolean> {
        const path = encode(roomId);
        const join = async () => (await this.call("post", `_matrix/client/v3/join/${path}`, {}, token)).status === 200;
        if (await join()) return true;

        const answer = await this.expect("get", `_synapse/admin/v1/rooms/${path}/members`);
        const admin = String((await this.expect("get", "_matrix/client/v3/account/whoami")).user_id);
        const members = list(answer.members)
            .map(String)
            .filter((member) => member !== userId && member.endsWith(`:${this.domain}`))
            // The server's own admin first: nobody else is acted for
            .sort((a, b) => Number(b === admin) - Number(a === admin));
        for (const member of members) {
            let theirs: string | undefined;
            if (member !== admin) {
                const login = await this.call("post", `_synapse/admin/v1/users/${encode(member)}/login`, {
                    valid_until_ms: this.options.now() + 5 * 60_000,
                });
                if (login.status !== 200) continue;
                theirs = String(record(login.data).access_token);
            }
            try {
                const invited = await this.call(
                    "post",
                    `_matrix/client/v3/rooms/${path}/invite`,
                    { user_id: userId },
                    theirs
                );
                if (invited.status === 200) return join();
            } finally {
                if (theirs) await this.call("post", "_matrix/client/v3/logout", {}, theirs);
            }
        }
        return false;
    }

    private async leftovers(
        roomId: string,
        userId: string,
        erase: boolean,
        pictures: Set<string>
    ): Promise<ChatEvent[]> {
        const filter = encode(
            JSON.stringify({
                senders: [userId],
                types: erase ? ["m.room.member", "m.reaction", "m.sticker"] : ["m.room.member"],
            })
        );
        const found: ChatEvent[] = [];
        let from: string | undefined;
        for (;;) {
            const page = await this.expect(
                "get",
                `_synapse/admin/v1/rooms/${encode(roomId)}/messages?dir=b&limit=100&filter=${filter}` +
                    (from ? `&from=${encode(from)}` : "")
            );
            const chunk = list(page.chunk) as ChatEvent[];
            for (const event of chunk) {
                const member = event.type === "m.room.member";
                if (member && event.content.avatar_url) pictures.add(event.content.avatar_url);
                if (event.unsigned?.redacted_because) continue;
                if (member && !(event.content.displayname || event.content.avatar_url)) continue;
                found.push(event);
            }
            if (chunk.length === 0 || typeof page.end !== "string" || page.end === from) return found;
            from = page.end;
        }
    }

    private async redact(roomId: string, events: ChatEvent[], token?: string): Promise<void> {
        for (const event of events) {
            this.transaction += 1;
            await this.expect(
                "put",
                `_matrix/client/v3/rooms/${encode(roomId)}/redact/${encode(
                    event.event_id
                )}/leaving-${this.options.now()}-${this.transaction}`,
                {},
                token
            );
        }
    }

    /** "Erase": every file they uploaded. "Keep": only their pictures. */
    private async removeFiles(userId: string, erase: boolean, pictures: Set<string>): Promise<void> {
        const path = `_synapse/admin/v1/users/${encode(userId)}/media`;
        if (erase) {
            for (;;) {
                const answer = await this.expect("delete", `${path}?limit=1000`);
                if (list(answer.deleted_media).length === 0) return;
            }
        }
        const theirs = new Set<string>();
        let from: unknown = 0;
        while (from !== undefined) {
            const page: Record<string, unknown> = await this.expect("get", `${path}?limit=1000&from=${Number(from)}`);
            for (const media of list(page.media).map(record)) theirs.add(String(media.media_id));
            from = page.next_token;
        }
        for (const picture of pictures) {
            const [server, id] = picture.replace(/^mxc:\/\//, "").split("/");
            // A picture they did not upload (the sign-in's own, somebody else's) is not theirs to take
            if (server !== this.domain || !id || !theirs.has(id)) continue;
            await this.expect("delete", `_synapse/admin/v1/media/${encode(server)}/${encode(id)}`);
        }
    }

    /**
     * Cuts the link between the closed account and the sign-in, so the same person gets a new account next time. The chat
     * server forgets a link it has remembered only when it is written again, so it is written once before it is removed.
     */
    private async unlink(account: Account): Promise<void> {
        if (account.externalIds.length === 0) return;
        const path = `_synapse/admin/v2/users/${encode(account.name)}`;
        await this.expect("put", path, { external_ids: account.externalIds });
        await this.expect("put", path, { external_ids: [] });
    }
}

/**
 * Closing an account can take minutes, longer than a request should wait: it runs here, and Orbit asks again until it is
 * done. A restart loses nothing, because asking again starts it again.
 */
export class ChatAccountJobs {
    private readonly jobs = new Map<string, { finished: boolean; error?: Error }>();

    ask(key: string, work: () => Promise<void>): "working" | "done" {
        const job = this.jobs.get(key);
        if (job) {
            if (!job.finished) return "working";
            this.jobs.delete(key);
            if (job.error) throw job.error;
            return "done";
        }
        const started: { finished: boolean; error?: Error } = { finished: false };
        this.jobs.set(key, started);
        work()
            .catch((error: unknown) => {
                started.error = error instanceof Error ? error : new Error("Unknown failure");
            })
            .finally(() => {
                started.finished = true;
            });
        return "working";
    }
}
