/**
 * The team chat of a Brick a team shares: the Brick makes the room and keeps the people in it matched to the people of the
 * Brick, which Orbit says (GET /api/bots/:id/team-chat). Everyone in the Brick sees the same thing there, so nobody else may
 * be in it: whoever is not in the Brick is taken out before anything is answered, and when that fails the Brick holds back.
 *
 * The room is kept in Orbit and never in the list of direct chats: with one teammate not joined yet it holds two, and must
 * not be taken for the holder's own chat with the Brick.
 */

export interface TeamPerson {
    uuid: string;
    name: string;
    /** Their chat address; null when their chat is not connected yet. */
    chatId: string | null;
    part: 'runs' | 'uses';
    holder: boolean;
}

export interface TeamRoster {
    botId: string;
    name: string;
    roomId: string | null;
    /** Somebody besides the holder has joined the Brick: there is a team to chat with. */
    shared: boolean;
    people: TeamPerson[];
}

export function teamRosterOf(data: unknown): TeamRoster | null {
    const raw = data as Partial<Record<keyof TeamRoster, unknown>> | null;
    if (!raw || typeof raw.botId !== 'string' || typeof raw.name !== 'string' || !Array.isArray(raw.people)) return null;
    const people = (raw.people as Partial<Record<keyof TeamPerson, unknown>>[]).flatMap((person): TeamPerson[] =>
        typeof person?.uuid === 'string' && typeof person.name === 'string'
            ? [{ uuid: person.uuid, name: person.name, chatId: typeof person.chatId === 'string' && person.chatId ? person.chatId : null, part: person.part === 'runs' ? 'runs' : 'uses', holder: person.holder === true }]
            : []
    );
    return { botId: raw.botId, name: raw.name, roomId: typeof raw.roomId === 'string' && raw.roomId ? raw.roomId : null, shared: raw.shared === true, people };
}

export interface TeamRoomsOrbit {
    teamRoom(botId: string): Promise<TeamRoster | null>;
    keepTeamRoom(botId: string, roomId: string, replaces?: string | null): Promise<string | null>;
    teamRooms(roomId?: string): Promise<{ botId: string; roomId: string }[]>;
}

export interface TeamRoomsClient {
    createRoom(userId: string, body: Record<string, unknown>): Promise<string>;
    invite(userId: string, roomId: string, invitee: string): Promise<void>;
    kick(userId: string, roomId: string, target: string, reason: string): Promise<void>;
    leaveRoom(userId: string, roomId: string): Promise<void>;
    getMemberships(userId: string, roomId: string): Promise<{ userId: string; membership: string; sender: string }[] | null>;
}

export interface TeamRoomsDeps {
    orbit: TeamRoomsOrbit;
    client: TeamRoomsClient;
    botUserId(botId: string): string;
    /** The Brick's chat account is there with its name and picture, before it makes a room. */
    ensureAccount(botId: string): Promise<void>;
    /** A Brick whose chats are being purged makes and changes nothing. */
    silenced(botId: string): boolean;
}

export type TeamOpen = { roomId: string } | { refused: 'not_found' | 'not_member' | 'not_shared' | 'no_chat' };

/** What one look at a team chat found. `blocked`: someone who may not read it could not be taken out. */
export interface TeamState {
    roster: TeamRoster;
    roomId: string;
    blocked: boolean;
    /** Chat addresses that are in the room now, besides the Brick. */
    joined: string[];
}

const PRESENT = new Set(['join', 'invite', 'knock']);
/** How long a room Orbit said was no team chat is not asked about again. */
const NOT_A_TEAM_MS = 60 * 1000;
const NOT_A_TEAM_MAX = 1000;
/** How often every team chat is matched to its Brick again: what ends a place in a Brick can happen anywhere in Orbit. */
export const TEAM_SWEEP_MS = 60 * 1000;
export const LEFT_BRICK_REASON = 'Can no longer use this Brick';

/**
 * The room a team chat is made as: invite only, nobody but the Brick can invite, remove or rename, and new teammates see
 * what was said. The Brick is not named among the power levels: the server gives the maker full power itself, and newer
 * room versions refuse a room that names them.
 */
export function teamRoomBody(botId: string, name: string): Record<string, unknown> {
    return {
        preset: 'private_chat',
        visibility: 'private',
        name,
        is_direct: false,
        initial_state: [
            { type: 'm.room.history_visibility', state_key: '', content: { history_visibility: 'shared' } },
            { type: 'm.room.guest_access', state_key: '', content: { guest_access: 'forbidden' } },
            { type: 'universe.team_chat', state_key: '', content: { bot_id: botId } },
        ],
        power_level_content_override: { users_default: 0, events_default: 0, state_default: 50, invite: 50, kick: 50, ban: 50, redact: 50 },
    };
}

export class TeamRooms {
    private rooms = new Map<string, string>();
    private notTeams = new Map<string, number>();
    /** One piece of work at a time for a Brick: two opens never make two rooms. */
    private turns = new Map<string, Promise<unknown>>();
    private timer: NodeJS.Timeout | undefined;
    private sweeping = false;

    constructor(private deps: TeamRoomsDeps) {}

    start(): void {
        this.stop();
        void this.sweep();
        this.timer = setInterval(() => void this.sweep(), TEAM_SWEEP_MS);
        this.timer.unref?.();
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
    }

    /** The Brick whose team chat this room is, or null. Throws when Orbit cannot say. */
    async botFor(roomId: string): Promise<string | null> {
        const known = this.rooms.get(roomId);
        if (known) return known;
        const asked = this.notTeams.get(roomId);
        if (asked !== undefined && Date.now() - asked < NOT_A_TEAM_MS) return null;
        const found = (await this.deps.orbit.teamRooms(roomId)).find((chat) => chat.roomId === roomId);
        if (found) {
            this.rooms.set(roomId, found.botId);
            return found.botId;
        }
        this.notTeams.delete(roomId);
        this.notTeams.set(roomId, Date.now());
        if (this.notTeams.size > NOT_A_TEAM_MAX) this.notTeams.delete(this.notTeams.keys().next().value!);
        return null;
    }

    private inTurn<T>(botId: string, work: () => Promise<T>): Promise<T> {
        const run = (this.turns.get(botId) ?? Promise.resolve()).catch(() => undefined).then(work);
        this.turns.set(botId, run);
        const clear = () => {
            if (this.turns.get(botId) === run) this.turns.delete(botId);
        };
        void run.then(clear, clear);
        return run;
    }

    /**
     * The person opens the team chat of a Brick they are in: made if there is none (or the one kept is gone), with everyone
     * in the Brick invited, and them invited back if they had left the room. `userUuid` is the signed-in person.
     */
    open(botId: string, userUuid: string): Promise<TeamOpen> {
        return this.inTurn(botId, async (): Promise<TeamOpen> => {
            const roster = await this.deps.orbit.teamRoom(botId);
            if (!roster || this.deps.silenced(botId)) return { refused: 'not_found' };
            const person = roster.people.find((one) => one.uuid === userUuid);
            if (!person) return { refused: 'not_member' };
            if (!roster.shared) return { refused: 'not_shared' };
            if (!person.chatId) return { refused: 'no_chat' };
            await this.deps.ensureAccount(botId);
            const botUserId = this.deps.botUserId(botId);
            let roomId = roster.roomId;
            let replaces: string | null = null;
            if (roomId && !(await this.botIsIn(botUserId, roomId))) {
                replaces = roomId;
                roomId = null;
            }
            if (!roomId) {
                const made = await this.deps.client.createRoom(botUserId, teamRoomBody(botId, roster.name));
                try {
                    roomId = await this.deps.orbit.keepTeamRoom(botId, made, replaces);
                } catch (error) {
                    // Nobody is in it yet, so it is left. Had Orbit kept it after all, the next open finds the Brick gone and swaps it
                    await this.deps.client.leaveRoom(botUserId, made).catch(() => undefined);
                    throw error;
                }
                if (replaces) this.rooms.delete(replaces);
                if (roomId !== made) await this.deps.client.leaveRoom(botUserId, made).catch(() => undefined);
                if (!roomId) return { refused: 'not_found' };
            }
            this.rooms.set(roomId, botId);
            await this.match(botId, roomId, roster, person.chatId);
            return { roomId };
        });
    }

    private async botIsIn(botUserId: string, roomId: string): Promise<boolean> {
        const members = await this.deps.client.getMemberships(botUserId, roomId);
        return !!members?.some((member) => member.userId === botUserId && member.membership === 'join');
    }

    /** The team chat as it is now, with its people matched first. Null when this room is no team chat any more. */
    check(botId: string, roomId: string): Promise<TeamState | null> {
        return this.inTurn(botId, async () => {
            const roster = await this.deps.orbit.teamRoom(botId);
            if (!roster || roster.roomId !== roomId || this.deps.silenced(botId)) return null;
            return this.match(botId, roomId, roster);
        });
    }

    /** The team chat of this Brick as it is now, or null when it has none. */
    look(botId: string): Promise<TeamState | null> {
        return this.inTurn(botId, async () => {
            const roster = await this.deps.orbit.teamRoom(botId);
            if (!roster?.roomId || this.deps.silenced(botId)) return null;
            this.rooms.set(roster.roomId, botId);
            return this.match(botId, roster.roomId, roster);
        });
    }

    /**
     * Makes the room's people the Brick's people. Whoever is not in the Brick is taken out first. Then, while there is a
     * team, whoever is in the Brick and was never in the room, or was taken out of it, is invited; someone who left it
     * themselves is left alone until they open it (`asking`).
     */
    private async match(botId: string, roomId: string, roster: TeamRoster, asking?: string): Promise<TeamState> {
        const botUserId = this.deps.botUserId(botId);
        const members = await this.deps.client.getMemberships(botUserId, roomId);
        if (!members) throw new Error(`The Brick is not in its team chat ${roomId}`);
        const wanted = new Set(roster.people.flatMap((person) => (person.chatId ? [person.chatId] : [])));
        const known = new Map(members.map((member) => [member.userId, member]));
        let blocked = false;
        for (const member of members) {
            if (member.userId === botUserId || wanted.has(member.userId) || !PRESENT.has(member.membership)) continue;
            try {
                await this.deps.client.kick(botUserId, roomId, member.userId, LEFT_BRICK_REASON);
                known.set(member.userId, { ...member, membership: 'leave', sender: botUserId });
            } catch (error) {
                blocked = true;
                console.warn(`[TeamRooms] Could not take someone out of the team chat of bot ${botId}:`, error instanceof Error ? error.message : error);
            }
        }
        if (roster.shared) {
            for (const chatId of wanted) {
                const member = known.get(chatId);
                if (member && (PRESENT.has(member.membership) || member.membership === 'ban')) continue;
                if (member && member.sender === chatId && chatId !== asking) continue;
                await this.deps.client.invite(botUserId, roomId, chatId).catch((error) => {
                    // Whoever is opening it cannot get in without this one, so their open fails and they can try again
                    if (chatId === asking) throw error;
                    console.warn(`[TeamRooms] Could not invite someone to the team chat of bot ${botId}:`, error instanceof Error ? error.message : error);
                });
            }
        }
        const joined = [...known.values()].filter((member) => member.userId !== botUserId && member.membership === 'join').map((member) => member.userId);
        return { roster, roomId, blocked, joined };
    }

    /** Every team chat matched again, one pass at a time. Never throws. */
    async sweep(): Promise<void> {
        if (this.sweeping) return;
        this.sweeping = true;
        try {
            await this.sweepAll();
        } finally {
            this.sweeping = false;
        }
    }

    private async sweepAll(): Promise<void> {
        let chats: { botId: string; roomId: string }[];
        try {
            chats = await this.deps.orbit.teamRooms();
        } catch (error) {
            console.warn('[TeamRooms] Could not list the team chats:', error instanceof Error ? error.message : error);
            return;
        }
        for (const chat of chats) {
            this.rooms.set(chat.roomId, chat.botId);
            await this.check(chat.botId, chat.roomId).catch((error) =>
                console.warn(`[TeamRooms] Could not match the team chat of bot ${chat.botId}:`, error instanceof Error ? error.message : error)
            );
        }
    }
}
