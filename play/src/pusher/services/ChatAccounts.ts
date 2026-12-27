/* eslint-disable no-await-in-loop -- one call at a time on purpose: the chat server is shared with everyone chatting */
import { createHash, randomUUID } from "crypto";
/**
 * The chat side of deleting an account (Orbit #509): lock it while the person can still change their mind, and at the end
 * close it on the chat server. Orbit asks, the game server does it, because the chat server's admin sign-in lives here.
 *
 * "Erase" takes what they sent, in every room, with its files. "Keep" leaves what they sent and takes their name and
 * picture. Both take their name off the lines that say they were invited or joined, also in rooms they had left, close the account,
 * and cut the link to their sign-in, so signing in later starts a new, empty chat account.
 *
 * Every step can be run again: a run that stops half way is finished by the next one.
 */

export interface ChatPerson {
    /** The sign-in subject: what the chat server knows them by when they sign in. */
    subject: string;
    /** The chat server's name for the sign-in service the subject is from. Can be left out where it offers only one. */
    provider?: string;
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
    /** From this server and others. */
    members: number;
    name: string;
    encrypted: boolean;
}

interface ChatEvent {
    event_id: string;
    type: string;
    state_key?: string;
    content: {
        membership?: string;
        displayname?: string;
        avatar_url?: string;
        body?: unknown;
        url?: unknown;
        "m.relates_to"?: { key?: unknown; "m.in_reply_to"?: unknown };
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

/** An account that may be theirs cannot be shown to be, so nothing of it is read or changed. */
export class NotTheirChatAccount extends Error {
    constructor() {
        super("A chat account could not be checked as this person's");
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
/**
 * The uploader's lasting link to a file a Brick keeps as a bucket and id (it sends on to wherever the file is). The uploader's
 * address may be given relative to where the game is served.
 */
export const storedFileLink = (
    stored: { bucket: string; fileId: string },
    uploaderUrl: string,
    servedAt: string
): string =>
    new URL(
        `chat-file/${encode(stored.bucket)}/${encode(stored.fileId)}`,
        new URL(uploaderUrl.replace(/\/*$/, "/"), servedAt || undefined)
    ).href;

const sameEmail = (a: unknown, b: string | null | undefined): boolean =>
    typeof a === "string" && !!b && a.toLowerCase() === b.toLowerCase();

function sentMessage(event: {
    type: string;
    origin_server_ts?: number;
    content: { body?: unknown; url?: unknown; "m.relates_to"?: { key?: unknown; "m.in_reply_to"?: unknown } };
}): SentMessage {
    const at = new Date(event.origin_server_ts ?? 0).toISOString();
    if (event.type === "m.room.encrypted") return { at, kind: "encrypted" };
    if (event.type === "m.reaction") {
        const key = event.content["m.relates_to"]?.key;
        return { at, kind: "reaction", text: typeof key === "string" ? key : "" };
    }
    const body = typeof event.content.body === "string" ? event.content.body : "";
    // Some chat apps put the message being answered, in somebody else's words, on top of the answer
    const text = event.content["m.relates_to"]?.["m.in_reply_to"] ? body.replace(/^> <@.*\n(?:>.*\n)*\n?/, "") : body;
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
        const { accounts, byAddressOnly } = await this.accountsOf(person);
        for (const account of accounts) {
            if (!account.deactivated) await this.setLocked(account.name, locked);
        }
        // Theirs are done, but not every account that may be theirs was
        if (byAddressOnly) throw new NotTheirChatAccount();
    }

    /** `guard`: given when this is one server's turn at a removal that another may take over. */
    async remove(person: ChatPerson, erase: boolean, guard?: RemovalGuard): Promise<RemovalLeft> {
        const mine = guard ? this.fenced(guard) : this;
        const { accounts, byAddressOnly } = await mine.accountsOf(person);
        let roomsLeft = 0;
        for (const account of accounts) {
            if (!account.deactivated) roomsLeft += await mine.close(account.name, erase, guard);
            await mine.unlink(account);
        }
        // Theirs are closed, but it is not done while an account is left that may be theirs
        if (byAddressOnly) throw new NotTheirChatAccount();
        return { roomsLeft };
    }

    /** Locks an account a removal had to unlock, unless it is closed or gone. */
    async secure(userId: string): Promise<void> {
        const answer = await this.call("get", `_synapse/admin/v2/users/${encode(userId)}`);
        if (answer.status === 404) return;
        if (answer.status !== 200) throw new Error(`Looking up the account answered ${answer.status}`);
        const user = record(answer.data);
        if (user.deactivated !== true && user.deactivated !== 1) await this.setLocked(userId, true);
    }

    /** Changes nothing once another server has the job. Signing out of what it signed in to is still done. */
    private fenced(guard: RemovalGuard): ChatAccounts {
        return new ChatAccounts(
            async (method, path, body, token) => {
                if (method !== "get" && !path.endsWith("/logout")) await guard.check();
                return this.call(method, path, body, token);
            },
            this.domain,
            this.options
        );
    }

    /**
     * What they sent, room by room, for "Download my data". Only what they wrote themselves. `partial`: an account that may
     * be theirs is left out, so whoever makes their file has to say it is not all there.
     */
    async messages(
        person: ChatPerson,
        cursor?: MessageCursor
    ): Promise<{
        chats: { id: string; name: string; messages: SentMessage[] }[];
        next?: MessageCursor;
        partial?: true;
    }> {
        const { accounts, byAddressOnly } = await this.accountsOf(person);
        const senders = accounts.map((account) => account.name);
        const partial: { partial?: true } = byAddressOnly ? { partial: true } : {};
        const chats: { id: string; name: string; messages: SentMessage[] }[] = [];
        if (senders.length === 0) return { chats, ...partial };
        const filter = encode(JSON.stringify({ senders, types: SENT_TYPES }));
        const rooms = (await this.rooms()).sort((a, b) => (a.id < b.id ? -1 : 1));
        let count = 0;
        let looked = 0;
        for (const room of rooms) {
            if (cursor && room.id < cursor.room) continue;
            if (looked++ >= ROOMS_PER_PAGE) return { chats, next: { room: room.id }, ...partial };
            let from = room.id === cursor?.room ? cursor.from : undefined;
            const messages: SentMessage[] = [];
            const close = () => {
                if (messages.length > 0) chats.push({ id: room.id, name: room.name, messages });
            };
            for (;;) {
                if (count >= MESSAGES_PER_PAGE) {
                    close();
                    return { chats, next: { room: room.id, ...(from ? { from } : {}) }, ...partial };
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
                // A page can be empty with more behind it (the filter took everything): only no next one ends it
                if (typeof page.end !== "string" || page.end === from) break;
                from = page.end;
            }
            close();
        }
        return { chats, ...partial };
    }

    /** The files they uploaded to chats. `partial` as for their messages. */
    async files(person: ChatPerson): Promise<{ files: SentFile[]; partial?: true }> {
        const files: SentFile[] = [];
        const { accounts, byAddressOnly } = await this.accountsOf(person);
        for (const account of accounts) {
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
        return { files, ...(byAddressOnly ? { partial: true } : {}) };
    }

    /** Whether this file is one they uploaded: the only kind handed out. */
    async uploaded(person: ChatPerson, fileId: string): Promise<boolean> {
        const { accounts } = await this.accountsOf(person);
        const answer = await this.call("get", `_synapse/admin/v1/media/${encode(this.domain)}/${encode(fileId)}`);
        if (answer.status === 404) return false;
        if (answer.status !== 200) throw new Error(`Looking up a file answered ${answer.status}`);
        const owner = record(record(answer.data).media_info).user_id;
        return accounts.some((account) => account.name === owner);
    }

    /**
     * Only accounts the chat server ties to this sign-in itself. An address helps find them and proves nothing: it can pass
     * to somebody else, or stay on an older account. So can a subject at another sign-in service. `byAddressOnly`: one was
     * found that only the address ties to them, or a sign-in that cannot be told from theirs, so it is neither read nor
     * changed.
     */
    private async accountsOf(person: ChatPerson): Promise<{ accounts: Account[]; byAddressOnly: boolean }> {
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
        // Also by the sign-in itself: an account can have neither an address nor been written down for them
        const signIn = await this.signedInWith(person);
        for (const id of signIn.found) ids.add(id);
        const theirService = person.provider ?? (signIn.offered.length === 1 ? signIn.offered[0] : undefined);
        const known = theirService !== undefined && signIn.offered.includes(theirService);

        const accounts: Account[] = [];
        let refused = false;
        let byAddressOnly = false;
        for (const id of ids) {
            const answer = await this.call("get", `_synapse/admin/v2/users/${encode(id)}`);
            if (answer.status === 404) continue;
            if (answer.status !== 200) throw new Error(`Looking up the account answered ${answer.status}`);
            const user = record(answer.data);
            // creation_ts is in seconds
            if (person.createdBefore !== undefined && Number(user.creation_ts) * 1000 > person.createdBefore) continue;
            const externalIds = list(user.external_ids) as Account["externalIds"];
            const threepids = list(user.threepids).map(record);
            const sameSubject = externalIds.filter((link) => link.external_id === person.subject);
            const theirs = sameSubject.some((link) => link.auth_provider === theirService);
            // Under a service that cannot be told from theirs: several are offered and none was named, the one named is not
            // offered, or the account's is offered no longer (renamed, or replaced)
            const maybe = sameSubject.some((link) => !known || !signIn.offered.includes(link.auth_provider));
            // An account tied to another sign-in is that one's, also when it still carries their address
            const addressOnly =
                !theirs &&
                (maybe ||
                    (externalIds.length > 0
                        ? externalIds.some((link) => sameEmail(link.external_id, person.email))
                        : threepids.some((threepid) => sameEmail(threepid.address, person.email))));
            const deactivated = user.deactivated === true || user.deactivated === 1;
            if (theirs) {
                // Never the server's own admin or a Brick's account
                if (user.admin || user.appservice_id) throw new NotTheirChatAccount();
                accounts.push({ name: id, deactivated, externalIds });
            } else if (addressOnly) {
                byAddressOnly = true;
            } else if (id === recorded && !(deactivated && externalIds.length === 0 && threepids.length === 0)) {
                // (A closed account with no links left is one an earlier run finished)
                refused = true;
            }
        }
        // What was written down is somebody else's: never touched, and only a reason to stop when nothing is shown to be theirs
        if ((refused || byAddressOnly) && accounts.length === 0) throw new NotTheirChatAccount();
        return { accounts, byAddressOnly };
    }

    /**
     * The sign-in services the chat server offers, and the accounts it ties to this subject or address at any of them, or at
     * the one named.
     */
    private async signedInWith(person: ChatPerson): Promise<{ offered: string[]; found: string[] }> {
        const flows = list((await this.expect("get", "_matrix/client/v3/login")).flows).map(record);
        const offered = flows
            .flatMap((flow) => list(flow.identity_providers).map((service) => record(service).id))
            .filter((id): id is string => typeof id === "string");
        const found: string[] = [];
        for (const service of new Set([...offered, ...(person.provider ? [person.provider] : [])])) {
            for (const subject of [person.subject, person.email]) {
                if (!subject) continue;
                const answer = await this.call(
                    "get",
                    `_synapse/admin/v1/auth_providers/${encode(service)}/users/${encode(subject)}`
                );
                const userId = record(answer.data).user_id;
                if (answer.status === 200 && typeof userId === "string") found.push(userId);
                else if (answer.status !== 404) throw new Error(`Looking up the sign-in answered ${answer.status}`);
            }
        }
        return { offered, found };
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

    /** How many rooms still show their name or picture somewhere: nobody could take those lines back. */
    private async close(userId: string, erase: boolean, guard?: RemovalGuard): Promise<number> {
        await this.setLocked(userId, true);
        const failed = erase ? await this.redactEverything(userId) : 0;

        // Unlocking would wake their open chats, and what those send now would stay: they are signed out first
        const devices = await this.expect("get", `_synapse/admin/v2/users/${encode(userId)}/devices`);
        await this.expect("post", `_synapse/admin/v2/users/${encode(userId)}/delete_devices`, {
            devices: list(devices.devices).map((device) => record(device).device_id),
        });

        // A locked account cannot act, and the last steps are taken as the account itself. Whatever fails from here, the
        // closing included, locks it again. That it has to be is noted first, so it is done even if this server stops here
        await guard?.owe(userId);
        let roomsLeft = 0;
        try {
            await this.setLocked(userId, false);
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
                roomsLeft = await this.sweep(userId, token, erase, pictures);
                await this.removeFiles(userId, erase, pictures);
            } finally {
                await this.call("post", "_matrix/client/v3/logout", {}, token);
            }
            if (failed > 0) throw new Error(`${failed} messages could not be erased`);
            // Noted before the account is closed: a closed one is never looked through again
            await guard?.left(userId, roomsLeft);
            await this.expect("post", `_synapse/admin/v1/deactivate/${encode(userId)}`, { erase });
        } catch (error) {
            // Refused once another server has the job: locking it under that one would make it fail, and it has the note
            try {
                await this.setLocked(userId, true);
                await guard?.paid(userId);
            } catch {
                // Still owed
            }
            throw error;
        }
        await guard?.paid(userId);
        return roomsLeft;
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
                    members: Number(room.joined_members),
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
     * What "redact everything" leaves: their name and picture on join lines and on the invitations others sent them, and (for
     * "erase") reactions and stickers. What they cannot take back themselves (somebody else's invitation, a room they left or
     * were put out of, one where they may only read) somebody running the room does, so nobody sees them come and go. Only in a
     * room nobody runs do they go back in for a moment.
     */
    private async sweep(userId: string, token: string, erase: boolean, pictures: Set<string>): Promise<number> {
        const own = await this.expect("get", "_matrix/client/v3/joined_rooms", undefined, token);
        const stillIn = new Set(list(own.joined_rooms));
        let unreachable = 0;

        for (const room of await this.rooms()) {
            let events = await this.leftovers(room.id, userId, erase, pictures);
            if (events.length > 0 && stillIn.has(room.id)) events = await this.redact(room.id, events, token);
            if (events.length === 0) continue;
            if (room.localMembers === 0 && !stillIn.has(room.id)) {
                // No account here is in it, so nobody here can take the lines back. People from another server still see them
                if (room.members > 0) unreachable += 1;
                continue;
            }

            events = await this.redactAsRunner(room.id, userId, events);
            if (events.length > 0 && !stillIn.has(room.id) && (await this.comeBack(room.id, userId, token))) {
                try {
                    events = await this.redact(room.id, events, token);
                } finally {
                    await this.call("post", `_matrix/client/v3/rooms/${encode(room.id)}/leave`, {}, token);
                }
            }
            if (events.length > 0) unreachable += 1;
        }
        if (unreachable > 0) {
            console.warn(
                `Closing a chat account: their name could not be taken off some lines in ${unreachable} room(s)`
            );
        }
        return unreachable;
    }

    /** Takes lines back as somebody who runs the room: the server's own admin first. Gives back what is left. */
    private async redactAsRunner(roomId: string, userId: string, events: ChatEvent[]): Promise<ChatEvent[]> {
        const path = `_synapse/admin/v1/rooms/${encode(roomId)}`;
        const state = list((await this.expect("get", `${path}/state`)).state).map(record);
        const powers = record(state.find((event) => event.type === "m.room.power_levels")?.content);
        const creator = state.find((event) => event.type === "m.room.create")?.sender;
        const users = record(powers.users);
        const level = (value: unknown, otherwise: number) => (typeof value === "number" ? value : otherwise);
        const needed = Math.max(
            level(powers.redact, 50),
            level(record(powers.events)["m.room.redaction"], level(powers.events_default, 0))
        );
        const power = (member: string) =>
            // In the newest rooms whoever made the room is not listed, and can do everything
            level(users[member], member === creator ? 100 : level(powers.users_default, 0));

        const admin = await this.adminId();
        const runners = list((await this.expect("get", `${path}/members`)).members)
            .map(String)
            .filter((member) => member !== userId && member.endsWith(`:${this.domain}`) && power(member) >= needed)
            .sort((a, b) => Number(b === admin) - Number(a === admin) || power(b) - power(a))
            .slice(0, 5);
        let left = events;
        for (const runner of runners) {
            const asked = left;
            left = await this.as(runner, admin, asked, (token) => this.redact(roomId, asked, token));
            if (left.length === 0) break;
        }
        return left;
    }

    private async adminId(): Promise<string> {
        return String((await this.expect("get", "_matrix/client/v3/account/whoami")).user_id);
    }

    /** Does one thing with a short sign-in as this member, given up straight away. */
    private async as<T>(member: string, admin: string, refused: T, act: (token?: string) => Promise<T>): Promise<T> {
        if (member === admin) return act();
        const login = await this.call("post", `_synapse/admin/v1/users/${encode(member)}/login`, {
            valid_until_ms: this.options.now() + 5 * 60_000,
        });
        if (login.status !== 200) return refused;
        const token = String(record(login.data).access_token);
        try {
            return await act(token);
        } finally {
            await this.call("post", "_matrix/client/v3/logout", {}, token);
        }
    }

    /** Joins a room they left: straight in where anyone may, else after somebody still in it invites them. */
    private async comeBack(roomId: string, userId: string, token: string): Promise<boolean> {
        const path = encode(roomId);
        const join = async () => (await this.call("post", `_matrix/client/v3/join/${path}`, {}, token)).status === 200;
        if (await join()) return true;

        // Put out for good: nobody can invite them
        const state = list((await this.expect("get", `_synapse/admin/v1/rooms/${path}/state`)).state).map(record);
        const mine = state.find((event) => event.type === "m.room.member" && event.state_key === userId);
        if (record(mine?.content).membership === "ban") return false;

        const answer = await this.expect("get", `_synapse/admin/v1/rooms/${path}/members`);
        const admin = await this.adminId();
        const members = list(answer.members)
            .map(String)
            .filter((member) => member !== userId && member.endsWith(`:${this.domain}`))
            // The server's own admin first: nobody else is acted for
            .sort((a, b) => Number(b === admin) - Number(a === admin))
            .slice(0, 5);
        for (const member of members) {
            const invited = await this.as(member, admin, false, async (theirs) => {
                const answered = await this.call(
                    "post",
                    `_matrix/client/v3/rooms/${path}/invite`,
                    { user_id: userId },
                    theirs
                );
                return answered.status === 200;
            });
            if (invited) return join();
        }
        return false;
    }

    private async leftovers(
        roomId: string,
        userId: string,
        erase: boolean,
        pictures: Set<string>
    ): Promise<ChatEvent[]> {
        // The invitations others sent them carry their name and picture too, so member lines are looked at whoever wrote them
        const members = await this.linesOf(roomId, { types: ["m.room.member"] });
        const found: ChatEvent[] = [];
        for (const event of members) {
            if (event.state_key !== userId) continue;
            if (event.content.avatar_url) pictures.add(event.content.avatar_url);
            if (event.unsigned?.redacted_because) continue;
            if (event.content.displayname || event.content.avatar_url) found.push(event);
        }
        if (!erase) return found;
        const sent = await this.linesOf(roomId, { senders: [userId], types: ["m.reaction", "m.sticker"] });
        return [...found, ...sent.filter((event) => !event.unsigned?.redacted_because)];
    }

    private async linesOf(roomId: string, only: { senders?: string[]; types: string[] }): Promise<ChatEvent[]> {
        const filter = encode(JSON.stringify(only));
        const found: ChatEvent[] = [];
        let from: string | undefined;
        for (;;) {
            const page = await this.expect(
                "get",
                `_synapse/admin/v1/rooms/${encode(roomId)}/messages?dir=b&limit=100&filter=${filter}` +
                    (from ? `&from=${encode(from)}` : "")
            );
            const chunk = list(page.chunk) as ChatEvent[];
            found.push(...chunk);
            if (typeof page.end !== "string" || page.end === from) return found;
            from = page.end;
        }
    }

    /** Gives back the ones that this account may not take back. */
    private async redact(roomId: string, events: ChatEvent[], token?: string): Promise<ChatEvent[]> {
        const refused: ChatEvent[] = [];
        for (const event of events) {
            this.transaction += 1;
            const path = `_matrix/client/v3/rooms/${encode(roomId)}/redact/${encode(
                event.event_id
            )}/leaving-${this.options.now()}-${this.transaction}`;
            let answer = await this.call("put", path, {}, token);
            // Somebody running the room is held to the chat server's pace like anyone
            for (let tries = 0; answer.status === 429 && tries < 5; tries++) {
                const wait = Number(record(answer.data).retry_after_ms) || 5000;
                await new Promise<void>((resolve) => {
                    setTimeout(resolve, Math.min(wait, 30_000));
                });
                answer = await this.call("put", path, {}, token);
            }
            if (answer.status === 403) refused.push(event);
            else if (answer.status !== 200) throw new Error(`The chat server answered ${answer.status} to put redact`);
        }
        return refused;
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

/** Where a long job stands, for every game server to see. */
export interface JobRecord {
    /** Not there once an end has been said: then only the two fields after `started` still count. */
    state?: "working" | "done" | "failed";
    /** The game server doing it. */
    owner: string;
    /** When that server last said it was still at it (ms). */
    beat: number;
    error?: string;
    /** It failed because the account could not be shown to be theirs. */
    notTheirs?: boolean;
    /** The work itself is under way: a claim that was never started does not say so. */
    started?: boolean;
    /** How many turns there have been at this job: a later one takes over from an earlier one. */
    epoch?: number;
    /** Said with "done": rooms that still show their name or picture somewhere. */
    roomsLeft?: number;
}

/** What a removal could not do, though it is finished. */
export interface RemovalLeft {
    roomsLeft: number;
}

/**
 * What one turn hands to the next. Only that turn writes it, so a note that lands late from an older one never takes
 * anything from it.
 */
export interface TurnNote {
    /** Accounts that were unlocked for the last steps and are not yet known to be locked or closed again. */
    owed: string[];
    /** Rooms that still show their name or picture, for each account looked through (by a hash of its ID). */
    left: Record<string, number>;
}

export interface JobRecords {
    read(key: string): Promise<JobRecord | undefined>;
    write(key: string, record: JobRecord | undefined): Promise<void>;
    readTurn(key: string, epoch: number): Promise<TurnNote | undefined>;
    writeTurn(key: string, epoch: number, note: TurnNote): Promise<void>;
    /** Takes this turn at the job. Only one of all who ask gets it. */
    claim(key: string, epoch: number): Promise<boolean>;
    claimed(key: string, epoch: number): Promise<boolean>;
}

/** What one server's turn at a removal is held to. */
export interface RemovalGuard {
    /** Throws once another server has the job. */
    check(): Promise<void>;
    /** Before an account is unlocked: noted where every server sees it, or this throws. */
    owe(userId: string): Promise<void>;
    /** It is locked or closed again. */
    paid(userId: string): Promise<void>;
    /** Before an account is closed: the rooms that still show it, noted for whoever does the job after, or this throws. */
    left(userId: string, rooms: number): Promise<void>;
}

interface Turn {
    epoch: number;
    owed: Set<string>;
    /** As TurnNote.left, with what earlier turns counted. */
    left: Record<string, number>;
    /** Rooms left, as an earlier turn or this one counted them. */
    roomsLeft?: number;
}

const total = (left: Record<string, number>): number => Object.values(left).reduce((sum, rooms) => sum + rooms, 0);
const noted = (turn: Turn): TurnNote => ({ owed: [...turn.owed], left: { ...turn.left } });

/**
 * Kept on the chat server, which every game server shares, as account data of its own admin. The key is hashed: it names
 * a person's sign-in.
 */
export function chatJobRecords(call: ChatServerCall): JobRecords {
    const adminId = async () => {
        const who = await call("get", "_matrix/client/v3/account/whoami");
        const admin = record(who.data).user_id;
        if (who.status !== 200 || typeof admin !== "string") {
            throw new Error(`The chat server answered ${who.status} to whoami`);
        }
        return admin;
    };
    const path = async (key: string, epoch?: number) => {
        const admin = await adminId();
        const type =
            `universe.chat_removal.${createHash("sha256").update(key).digest("hex")}` +
            (epoch === undefined ? "" : `.turn.${epoch}`);
        return `_matrix/client/v3/user/${encode(admin)}/account_data/${type}`;
    };
    // One name of this kind can be given to a room only once, however many ask at the same moment: that is the claim
    const turn = async (key: string, epoch: number) => {
        const admin = await adminId();
        const domain = admin.slice(admin.indexOf(":") + 1);
        const name = `universe-removal-${createHash("sha256").update(key).digest("hex").slice(0, 32)}-${epoch}`;
        return { domain, path: `_matrix/client/v3/directory/room/${encode(`#${name}:${domain}`)}` };
    };
    /** The private room those names point at, made the first time it is needed. */
    let claimsRoom: string | undefined;
    const roomForClaims = async (domain: string) => {
        if (claimsRoom) return claimsRoom;
        const alias = "universe-removal-claims";
        const find = () => call("get", `_matrix/client/v3/directory/room/${encode(`#${alias}:${domain}`)}`);
        let found = await find();
        if (found.status === 404) {
            const made = await call("post", "_matrix/client/v3/createRoom", {
                room_alias_name: alias,
                preset: "private_chat",
                name: "Account removals",
            });
            // Refused when another server made it in the meantime
            found = made.status === 200 ? made : await find();
        }
        const roomId = record(found.data).room_id;
        if (found.status !== 200 || typeof roomId !== "string") {
            throw new Error(`The chat server answered ${found.status} to looking up the room for removals`);
        }
        // The same room whoever looked it up: two asking at once store the same
        claimsRoom ??= roomId;
        return claimsRoom;
    };
    return {
        async claim(key, epoch) {
            const { domain, path } = await turn(key, epoch);
            const put = async () => call("put", path, { room_id: await roomForClaims(domain) });
            let answer = await put();
            // The very first claims ever can reach the room for claims while another server is still making it
            if (answer.status === 400 || answer.status === 403) {
                await pause(CLAIMS_ROOM_MS);
                answer = await put();
            }
            if (answer.status === 409) return false;
            if (answer.status !== 200) throw new Error(`Claiming a job answered ${answer.status}`);
            return true;
        },
        async claimed(key, epoch) {
            const answer = await call("get", (await turn(key, epoch)).path);
            if (answer.status === 404) return false;
            if (answer.status !== 200) throw new Error(`Looking up a claim answered ${answer.status}`);
            return true;
        },
        async read(key) {
            const answer = await call("get", await path(key));
            if (answer.status === 404) return undefined;
            if (answer.status !== 200) throw new Error(`Looking up a job answered ${answer.status}`);
            const data = record(answer.data);
            // Account data cannot be removed, only emptied
            const kept = typeof data.state === "string" || typeof data.epoch === "number";
            return kept ? (data as unknown as JobRecord) : undefined;
        },
        async write(key, job) {
            const answer = await call("put", await path(key), job ?? {});
            if (answer.status !== 200) throw new Error(`Noting a job answered ${answer.status}`);
        },
        async readTurn(key, epoch) {
            const answer = await call("get", await path(key, epoch));
            if (answer.status === 404) return undefined;
            if (answer.status !== 200) throw new Error(`Looking up a turn answered ${answer.status}`);
            const data = record(answer.data);
            if (!Array.isArray(data.owed)) return undefined;
            return { owed: data.owed.map(String), left: record(data.left) as Record<string, number> };
        },
        async writeTurn(key, epoch, note) {
            const answer = await call("put", await path(key, epoch), note);
            if (answer.status !== 200) throw new Error(`Noting a turn answered ${answer.status}`);
        },
    };
}

/** Time for another server to finish making the room for claims */
const CLAIMS_ROOM_MS = 1_000;

/** How often a running job says so, and after how long of silence another server takes it over. */
const BEAT_MS = 30_000;
const STALE_MS = 4 * BEAT_MS;
/** The chat server has no "only if nobody has": a claim made at the same moment shows by then, and the last one noted stands. */
const SETTLE_MS = 3_000;

const pause = (ms: number) =>
    new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
    });

/** The work of one job. */
export type RemovalWork = (guard: RemovalGuard) => Promise<RemovalLeft | void>;

/**
 * Closing an account can take minutes, longer than a request should wait: it runs here, and Orbit asks again until it is
 * done. The next ask may reach another game server, so where the job stands is kept where they all see it: one of them
 * does it, and only its finishing says "done". A server that stops half way goes quiet, and the next ask starts it again.
 */
export class ChatAccountJobs {
    /** The jobs running in this process. */
    private readonly running = new Set<string>();
    /** Ends this server could not note: said when it is asked again, so finished work is not done over. */
    private readonly unnoted = new Map<string, JobRecord>();
    /** Turns somebody else claimed and has not noted, and since when this server has seen them. */
    private readonly blocked = new Map<string, { epoch: number; since: number }>();
    /** Turns with an account still to lock again, being tried from here. */
    private readonly retrying = new Set<string>();
    private readonly owner = randomUUID();

    constructor(
        private readonly records: JobRecords,
        private readonly options: { beatMs: number; staleMs: number; settleMs: number; now: () => number } = {
            beatMs: BEAT_MS,
            staleMs: STALE_MS,
            settleMs: SETTLE_MS,
            now: () => Date.now(),
        },
        /** Locks an account again that a removal unlocked (ChatAccounts.secure). */
        private readonly secure: (userId: string) => Promise<void> = () => Promise.resolve()
    ) {}

    /** `work` is given what keeps a server that another has taken over from changing anything. */
    async ask(key: string, work: RemovalWork): Promise<"working" | "done" | RemovalLeft> {
        if (this.running.has(key)) return "working";
        const asked = this.options.now();
        let job = await this.records.read(key);
        const unnoted = this.unnoted.get(key);
        // Only while the record is still this server's: without it, or under another's, it could answer a later request
        if (unnoted && job?.owner === this.owner) job = unnoted;
        else this.unnoted.delete(key);
        // An older turn's failure that landed late over a newer turn's note is not how the job ended. That turn notes itself
        // again while its server is there, and once it is quiet the next one starts
        if (job?.state === "failed" && (await this.records.claimed(key, (job.epoch ?? 0) + 1))) {
            job = { ...job, state: "working" };
        }
        if (job?.state === "done" || job?.state === "failed") {
            // A server that stopped may have left an account to lock again: nothing is said before that was tried
            const left = await this.handedOn(key, job.epoch ?? 0);
            if (left.owed.size > 0) {
                await this.lockOwed(key, left);
                await this.records.writeTurn(key, left.epoch, noted(left));
                // The server whose timer was trying may be gone: tried from here until the next ask
                this.lockLater(key, left);
            }
            // What outlives the answer: how many turns there have been. Locking can take long: a turn that began meanwhile
            // has its own note
            if (!(await this.records.claimed(key, left.epoch + 1))) {
                // Kept while a lock could not be given back: that note is what gets it tried again
                if (job.state === "done" && left.owed.size === 0) await this.emptyTurns(key, left.epoch);
                await this.records.write(key, this.carried(job));
            }
            this.unnoted.delete(key);
            if (job.state === "done") return job.roomsLeft ? { roomsLeft: job.roomsLeft } : "done";
            if (job.notTheirs) throw new NotTheirChatAccount();
            throw new Error(job.error ?? "Unknown failure");
        }
        if (job?.state === "working" && this.options.now() - job.beat < this.options.staleMs) return "working";
        // Asked twice at once
        if (this.running.has(key)) return "working";
        this.running.add(key);
        const mine: Turn = { epoch: 0, owed: new Set(), left: {} };
        try {
            const epoch = await this.claim(key, job?.epoch ?? 0);
            if (epoch === undefined) {
                this.running.delete(key);
                return "working";
            }
            mine.epoch = epoch;
            // Read after the claim: an older server that writes its note from here on sees the claim and stops
            const before = await this.handedOn(key, epoch - 1);
            mine.owed = before.owed;
            mine.left = before.left;
            // Rooms an earlier turn left stay noted: those accounts are closed by now, so this turn cannot count them
            mine.roomsLeft = Math.max(job?.roomsLeft ?? 0, total(before.left));
            await this.records.writeTurn(key, epoch, noted(mine));
            await this.records.write(key, this.note("working", mine));
            // A claim this slow to be noted may have landed after another server had looked and started
            if (this.options.settleMs > 0 && this.options.now() - asked > this.options.settleMs) {
                throw new Error("The chat server was too slow to note a job");
            }
            // Another server claimed it at the same moment, and noted it last: it is theirs
            if (!(await this.isMine(key, mine))) {
                this.running.delete(key);
                return "working";
            }
        } catch (error) {
            this.running.delete(key);
            throw error;
        }
        this.run(key, mine, work).catch((error: unknown) => {
            // Nothing is noted as done: the record goes quiet, and a later ask starts the job again
            console.warn("A chat account job could not be noted:", error instanceof Error ? error.message : "unknown");
        });
        return "working";
    }

    /**
     * The next turn at a job, taken by one server only. A turn whose taker stopped before noting it is passed over after as
     * long as a quiet job is.
     */
    private async claim(key: string, noted: number): Promise<number | undefined> {
        const stuck = this.blocked.get(key);
        const passed = stuck && stuck.epoch > noted && this.options.now() - stuck.since >= this.options.staleMs;
        const epoch = passed ? stuck.epoch + 1 : noted + 1;
        if (await this.records.claim(key, epoch)) {
            this.blocked.delete(key);
            return epoch;
        }
        if (!stuck || stuck.epoch < epoch) this.blocked.set(key, { epoch, since: this.options.now() });
        return undefined;
    }

    /** The newest turn's note up to this one: each begins with all the one before it left. */
    private async handedOn(key: string, upTo: number): Promise<Turn> {
        for (let epoch = upTo; epoch > 0; epoch -= 1) {
            const note = await this.records.readTurn(key, epoch);
            if (note) return { epoch: upTo, owed: new Set(note.owed), left: { ...note.left } };
        }
        return { epoch: upTo, owed: new Set(), left: {} };
    }

    /** Nothing is handed on from finished work, and what is owed names a chat ID: a turn that was taken over kept its own. */
    private async emptyTurns(key: string, upTo: number): Promise<void> {
        for (let epoch = upTo; epoch > 0; epoch -= 1) {
            const note = await this.records.readTurn(key, epoch);
            if (note && (note.owed.length > 0 || Object.keys(note.left).length > 0)) {
                await this.records.writeTurn(key, epoch, { owed: [], left: {} });
            }
        }
    }

    private async isMine(key: string, turn: Turn): Promise<boolean> {
        return this.standsFor(await this.records.read(key), turn);
    }

    /** What an earlier turn noted late, over this one, takes nothing away from it: a turn is claimed by one server only. */
    private standsFor(job: JobRecord | undefined, turn: Turn): boolean {
        return !!job && (job.owner === this.owner || (job.epoch !== undefined && job.epoch < turn.epoch));
    }

    private carried(job: JobRecord): JobRecord | undefined {
        if (job.epoch === undefined) return undefined;
        const { owner, beat, epoch, roomsLeft } = job;
        return { owner, beat, epoch, ...(roomsLeft ? { roomsLeft } : {}) };
    }

    private note(state: JobRecord["state"], turn: Turn, error?: unknown): JobRecord {
        return {
            state,
            owner: this.owner,
            beat: this.options.now(),
            epoch: turn.epoch,
            ...(turn.roomsLeft ? { roomsLeft: turn.roomsLeft } : {}),
            ...(error === undefined ? {} : { error: error instanceof Error ? error.message : "Unknown failure" }),
            ...(error instanceof NotTheirChatAccount ? { notTheirs: true } : {}),
        };
    }

    /** Refuses once a later turn has been claimed, and when that cannot be looked up. */
    private async stillMine(key: string, turn: Turn): Promise<void> {
        if (await this.records.claimed(key, turn.epoch + 1)) {
            throw new Error("Another server has taken this job over");
        }
    }

    private async lockOwed(key: string, turn: Turn): Promise<void> {
        for (const userId of turn.owed) {
            try {
                await this.stillMine(key, turn);
                await this.secure(userId);
                turn.owed.delete(userId);
            } catch (error) {
                console.warn(
                    "A chat account could not be locked again:",
                    error instanceof Error ? error.message : "unknown"
                );
            }
        }
    }

    /** Tried until the account is locked or closed, or another server has the job (and with it the note). */
    private lockLater(key: string, turn: Turn): void {
        const mine = `${turn.epoch} ${key}`;
        if (turn.owed.size === 0 || this.retrying.has(mine)) return;
        this.retrying.add(mine);
        const timer = setTimeout(() => {
            void (async () => {
                await this.stillMine(key, turn);
                await this.lockOwed(key, turn);
                await this.records.writeTurn(key, turn.epoch, noted(turn));
            })()
                .catch(() => {})
                .finally(() => {
                    this.retrying.delete(mine);
                    void this.records
                        .claimed(key, turn.epoch + 1)
                        .catch(() => false)
                        .then((theirs) => {
                            if (!theirs) this.lockLater(key, turn);
                        });
                });
        }, this.options.staleMs);
        timer.unref?.();
    }

    private async run(key: string, turn: Turn, work: RemovalWork): Promise<void> {
        try {
            if (this.options.settleMs > 0) {
                await pause(this.options.settleMs);
                if (!(await this.isMine(key, turn))) return;
            }
            await this.doAndNote(key, turn, work);
        } finally {
            this.running.delete(key);
        }
    }

    private async doAndNote(key: string, turn: Turn, work: RemovalWork): Promise<void> {
        // One after another, so an earlier one never lands on a later one. Taken over by another server, it is theirs to note
        let beating: Promise<unknown> = Promise.resolve();
        const noteIfMine = async (job: JobRecord): Promise<boolean> => {
            const now = await this.records.read(key);
            // A claim that never started work, landed late over this one, does not take it away
            const mine = this.standsFor(now, turn) || (now?.state === "working" && !now.started);
            if (!mine || (now?.epoch ?? 0) > turn.epoch) return false;
            await this.records.write(key, job);
            return true;
        };
        const working = () => ({ ...this.note("working", turn), started: true });
        const noteNow = () => {
            const written = beating.then(() => noteIfMine(working()));
            beating = written.catch(() => {});
            return written;
        };
        const beat = setInterval(() => {
            noteNow().catch(() => {});
        }, this.options.beatMs);
        // Said at once, so a server this one took over from knows it
        noteNow().catch(() => {});
        const guard: RemovalGuard = {
            check: () => this.stillMine(key, turn),
            owe: async (userId) => {
                await this.stillMine(key, turn);
                turn.owed.add(userId);
                // Not noted, not unlocked. Looked at again once written: a server that takes over later reads the note
                await this.records.writeTurn(key, turn.epoch, noted(turn));
                await this.stillMine(key, turn);
            },
            paid: async (userId) => {
                turn.owed.delete(userId);
                // Left noted if this fails: locking a closed account again does nothing
                await this.records.writeTurn(key, turn.epoch, noted(turn)).catch(() => {});
            },
            left: async (userId, rooms) => {
                const account = createHash("sha256").update(userId).digest("hex").slice(0, 16);
                if (rooms === 0 && turn.left[account] === undefined) return;
                turn.left[account] = rooms;
                turn.roomsLeft = total(turn.left);
                await this.records.writeTurn(key, turn.epoch, noted(turn));
                await this.stillMine(key, turn);
            },
        };
        // Owed from a server that stopped half way
        await this.lockOwed(key, turn);
        let failure: { error: unknown } | undefined;
        try {
            const result = await work(guard);
            // Kept on the turn, so every note of it from here on carries it
            if (result && result.roomsLeft > (turn.roomsLeft ?? 0)) turn.roomsLeft = result.roomsLeft;
        } catch (error) {
            failure = { error: error ?? "Unknown failure" };
        } finally {
            clearInterval(beat);
        }
        await this.lockOwed(key, turn);
        // Locks given back since the last note are taken off it. Left on if this fails: locking a closed account does nothing
        await this.records.writeTurn(key, turn.epoch, noted(turn)).catch(() => {});
        const ended: JobRecord = failure ? this.note("failed", turn, failure.error) : this.note("done", turn);
        // A beat on its way must not land on top of the end
        await beating;
        this.lockLater(key, turn);
        for (let attempt = 1; ; attempt += 1) {
            try {
                await noteIfMine(ended);
                return;
            } catch (error) {
                if (attempt === 3) {
                    this.unnoted.set(key, ended);
                    throw error;
                }
                await pause(this.options.settleMs);
            }
        }
    }
}
