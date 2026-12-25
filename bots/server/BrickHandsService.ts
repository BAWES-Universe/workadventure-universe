/**
 * A person's direct messages with a Brick that has a computer go to the Brick's own loop (server/BrickHandsHost). This joins that
 * loop to the chat: what a message needs before it is taken, what the Brick is in that chat, and how its words and files get there.
 */
import { createHash } from 'node:crypto';
import { brickModel, type HandsAi } from '../ai/hands/model';
import type { Attachment } from '../ai/hands/BrickHands';
import type { HeldClick, HandsFile, Turn } from '../ai/hands/types';
import type { HandsJobRef } from '../ai/hands/books';
import { COMPUTER_SCRIPTS } from '../ai/hands/scripts';
import type { ComputerLine } from '../ai/hands/computerLine';
import type { AIService } from '../ai/AIService';
import type { DmReply } from './DmReplyService';
import type { ClickPlace } from '../mcp/HandsClickCard';
import { BrickHandsHost, fixedWords, type HandsBrick, type HandsWhere, type HostOrbit } from './BrickHandsHost';
import type { AttachedFile, ComputerSpoke } from './ComputerReports';
import type { ReplyLimitReached } from '../ai/types';

/** The Brick's settings that its own work uses. */
export interface HandsConfig {
    providerId: string;
    instructions: string;
    roomUrl?: string;
    toolTimeoutSeconds?: number | null;
}

export interface HandsPerson {
    matrixUserId: string;
    uuid: string;
    name: string | null;
    isGuest: boolean;
}

/** The direct chat side: the Brick's settings and the person's conversation, as replies keep them. */
export interface HandsPeople {
    /** Null: no AI, or the Brick was deleted. */
    config(botId: string): Promise<HandsConfig | null>;
    /** The person's memory for this Brick is loaded and theirs: the id it is kept under. */
    ready(botId: string, person: HandsPerson, roomId?: string): Promise<number>;
    history(botId: string, playerId: number): Turn[];
    /** The words as a reply, with what the tools left to go with them: taken, so it goes once. */
    reply(botId: string, person: HandsPerson, playerId: number, words: string, roomId: string): Promise<DmReply>;
}

export interface HandsSurface {
    /** Sent as any reply is; `files` are what was made on the computer. */
    deliver(botId: string, matrixUserId: string, roomId: string, reply: DmReply, transactionId: string, files?: AttachedFile[]): Promise<ComputerSpoke>;
    approve(place: ClickPlace, click: HeldClick, signal: AbortSignal): Promise<boolean | null>;
    /** One line about the computer in that chat (done, or what the person pressed). The same id is the same line. */
    mark(botId: string, matrixUserId: string, roomId: string, line: ComputerLine, transactionId: string): Promise<ComputerSpoke>;
}

export interface BrickHandsServiceDeps {
    orbit: HostOrbit;
    ai: HandsAi & Pick<AIService, 'handsOn' | 'handsAllowance' | 'handsExtras' | 'recordHandsReply'>;
    people: HandsPeople;
    surface: HandsSurface;
    run: string;
    /** How long a message's reply waits for the first words before it leaves the loop to say them. */
    firstWordsMs?: number;
    timing?: ConstructorParameters<typeof BrickHandsHost>[0]['timing'];
}

/** What became of a message that is the loop's. `taken`: the loop has it and says what there is to say. */
export type HandsTaken = { taken: true } | { resting: string } | { replyLimit: ReplyLimitReached };

const FIRST_WORDS_MS = 60_000;
/** How many chats' newest message is remembered while it waits for its turn. */
const LATEST_KEPT = 1000;
/** The same most as a file handed to a computer anywhere else. */
export const HANDS_FILE_MOST = 25 * 1024 * 1024;

const MIME: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    pdf: 'application/pdf',
    txt: 'text/plain',
    md: 'text/markdown',
    csv: 'text/csv',
    json: 'application/json',
    html: 'text/html',
    zip: 'application/zip',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    m4a: 'audio/mp4',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
export const mimeOfName = (name: string): string => MIME[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream';

const attached = (file: HandsFile): AttachedFile => ({
    id: createHash('sha256').update(file.bytes).digest('hex').slice(0, 16),
    name: file.name,
    mime: mimeOfName(file.name),
    bytes: file.bytes.length,
    load: async () => file.bytes,
    delivered: async () => {},
});

/**
 * A message's place in its chat's line. `turn` comes when the messages before it are in; `done` lets the next one in.
 * `goIn` is said as the message goes into the work: true when one written after it went in first.
 */
export interface HandsPlace {
    turn(): Promise<void>;
    goIn(): boolean;
    done(): void;
}

/** A message that got stuck never holds the ones behind it up for longer than this. */
const PLACE_MOST_MS = 90_000;
/** Said with a message that was held up so long that a later one went in first: it must not undo what was said after it. */
export const OVERTAKEN_LINE = '[From the system: they wrote this BEFORE their last message, and it got to you after it. Where the two differ, the later message holds.]';
/** How long the chat's next event waits for a message to work already under way to be written down. */
const WRITTEN_MOST_MS = 10_000;

export class BrickHandsService {
    /** The end of each chat's line of messages coming in. */
    private readonly lines = new Map<string, Promise<void>>();
    readonly host: BrickHandsHost;
    /** Replies the chat has not taken yet, by the loop's own id. */
    private readonly unsent = new Map<string, DmReply>();
    /** Who is waiting for a chat's first words. */
    private readonly waiting = new Map<string, (eventId?: string) => void>();
    /** Who is told that a chat's work is now a job that outlives this server. */
    private readonly jobKept = new Map<string, (jobId: string) => void>();
    /** How many places each chat has given out, and the latest of them that went into the work. */
    private readonly places = new Map<string, { given: number; gone: number }>();
    /** The newest message of each chat that has reached this server, seen before it is handled, and what ends a wait for first words. */
    private readonly latest = new Map<string, string>();
    private readonly hurried = new Map<string, () => void>();
    /** What the last message of a chat said of its person: a job taken up after a restart knows only their ids. */
    private readonly persons = new Map<string, HandsPerson>();

    constructor(private readonly deps: BrickHandsServiceDeps) {
        this.host = new BrickHandsHost({
            orbit: deps.orbit,
            brick: (where, jobId) => this.brick(where, jobId),
            run: deps.run,
            timing: deps.timing,
        });
    }

    start(): void {
        this.host.start();
    }

    stop(): Promise<void> {
        return this.host.stop();
    }

    working(botId: string, room: string): boolean {
        return !!this.host.working(botId, room);
    }

    holds(botId: string, room: string): boolean {
        return this.host.holds(botId, room);
    }

    /**
     * A person's message has reached this server, before its turn to be handled. The events of a room are handled one after
     * another, so a message still waiting for the first words of its work stops waiting: the next one (it may say "stop") gets in.
     */
    hurry(botId: string, room: string, eventId: string): void {
        const key = `${botId}:${room}`;
        // Written last is kept longest: a chat whose messages never reach the loop falls out in the end
        this.latest.delete(key);
        this.latest.set(key, eventId);
        if (this.latest.size > LATEST_KEPT) this.latest.delete(this.latest.keys().next().value!);
        this.hurried.get(key)?.();
    }

    /**
     * Taken the moment a message comes in, before anything is awaited: messages reach the work in the order they were written,
     * also when an earlier one carries a file that takes long to fetch.
     */
    place(botId: string, room: string): HandsPlace {
        const key = `${botId}:${room}`;
        const before = this.lines.get(key) ?? Promise.resolve();
        let done!: () => void;
        const mine = new Promise<void>((resolve) => (done = resolve));
        const tail = before.then(() => mine);
        this.lines.set(key, tail);
        const count = this.places.get(key) ?? { given: 0, gone: 0 };
        this.places.set(key, count);
        const at = ++count.given;
        void tail.then(() => {
            if (this.lines.get(key) !== tail) return;
            this.lines.delete(key);
            this.places.delete(key);
        });
        return {
            goIn: () => {
                const overtaken = count.gone > at;
                count.gone = Math.max(count.gone, at);
                return overtaken;
            },
            turn: async () => {
                let timer: ReturnType<typeof setTimeout> | undefined;
                await Promise.race([before, new Promise<void>((resolve) => (timer = setTimeout(resolve, PLACE_MOST_MS)))]);
                clearTimeout(timer);
            },
            done,
        };
    }

    /**
     * A message of a direct chat. Null: it is not the loop's (this person has no computer with this Brick), and is answered as before.
     * `files` is read only once the message is certainly taken.
     */
    async take(
        botId: string,
        person: HandsPerson,
        room: string,
        text: string,
        files: (missed: (line: string) => void) => Promise<Attachment[]>,
        more: { place?: HandsPlace; answered?: (eventId: string) => unknown; taken?: () => void; eventId?: string } = {}
    ): Promise<HandsTaken | null> {
        const place = more.place ?? this.place(botId, room);
        try {
            return await this.takeInPlace(botId, person, room, text, files, place, more);
        } finally {
            place.done();
        }
    }

    private async takeInPlace(
        botId: string,
        person: HandsPerson,
        room: string,
        text: string,
        files: (missed: (line: string) => void) => Promise<Attachment[]>,
        place: HandsPlace,
        { answered, taken, eventId: mine }: { answered?: (eventId: string) => unknown; taken?: () => void; eventId?: string }
    ): Promise<HandsTaken | null> {
        const key = `${botId}:${room}`;
        const already = this.host.working(botId, room);
        const playerId = await this.deps.people.ready(botId, person, room);
        // Work under way takes every message of its chat, also when the computer has just been turned off: it says how that ended
        if (!this.host.holds(botId, room) && !(await this.deps.ai.handsOn(botId, playerId))) return null;
        const config = await this.deps.people.config(botId);
        if (!config) return null;
        // At a reply limit, or with a resting key, a message still reaches work under way: it may be the one that says to stop.
        // A job only held after its work came to rest is not under way: the limit holds there
        if (!already && !this.host.underWay(botId, room)) {
            const allowance = await this.deps.ai.handsAllowance({
                botId,
                providerId: config.providerId,
                asker: person.uuid,
                isGuest: person.isGuest,
                roomUrl: config.roomUrl,
            });
            if (allowance) return allowance;
        }
        this.persons.set(key, person);
        const where: HandsWhere = {
            botId,
            matrixUserId: person.matrixUserId,
            room,
            userId: person.uuid,
            isGuest: person.isGuest,
        };
        const missed: string[] = [];
        const carried = await files((line) => missed.push(line));
        await place.turn();
        // The first words prove the message was answered, also if this server stops before it returns from here
        let spoke!: (eventId?: string) => void;
        const first = new Promise<void>((resolve) => {
            spoke = (eventId) => {
                if (eventId) void Promise.resolve(answered?.(eventId)).catch(() => undefined);
                resolve();
            };
        });
        let followed: (() => void) | undefined;
        const next = new Promise<void>((resolve) => (followed = resolve));
        if (!already) {
            this.waiting.set(key, spoke);
            // A job with the message in its record answers it, also if this server stops before the first words
            this.jobKept.set(key, (jobId) => void Promise.resolve(answered?.(`job:${jobId}`)).catch(() => undefined));
            this.hurried.set(key, followed!);
            const newest = this.latest.get(key);
            if (mine && newest && newest !== mine) followed!();
        }
        try {
            // A file that did not get here is said with the message, so the Brick never looks for one that is not there
            // Each typed message is one reply, whatever the work it asks for then costs: counted as the loop starts to answer it
            const overtaken = place.goIn() ? [OVERTAKEN_LINE] : [];
            if (!(await this.host.say(where, [text, ...missed, ...overtaken].join('\n'), carried, mine))) return null;
            place.done();
            taken?.();
            let timer: ReturnType<typeof setTimeout> | undefined;
            // Messages of a chat are answered one at a time: a message to work already under way never holds up the next one
            if (already) {
                await Promise.race([this.host.written(botId, room), new Promise<void>((resolve) => (timer = setTimeout(resolve, WRITTEN_MOST_MS)))]);
                clearTimeout(timer);
                return { taken: true };
            }
            // Without a job nothing would answer after a restart, so the message stays unanswered on record until words come
            const late = new Promise<void>((resolve) => (timer = setTimeout(() => this.host.hasJob(botId, room) && resolve(), this.deps.firstWordsMs ?? FIRST_WORDS_MS)));
            await Promise.race([first, this.host.working(botId, room) ?? Promise.resolve(), late, next]);
            clearTimeout(timer);
            return { taken: true };
        } finally {
            if (this.waiting.get(key) === spoke) {
                this.waiting.delete(key);
                this.jobKept.delete(key);
            }
            if (this.hurried.get(key) === followed) this.hurried.delete(key);
            // The newest message of this chat has had its turn: nothing is left to wait for it
            if (mine && this.latest.get(key) === mine) this.latest.delete(key);
        }
    }

    /**
     * A line from the system for a direct chat: how an approved action ended, an App that was connected. It is not the person's
     * message. Null: the chat is not the loop's.
     */
    async hear(botId: string, person: HandsPerson, room: string, text: string): Promise<{ taken: true } | null> {
        const playerId = await this.deps.people.ready(botId, person, room);
        if (!this.host.holds(botId, room) && !(await this.deps.ai.handsOn(botId, playerId))) return null;
        this.persons.set(`${botId}:${room}`, person);
        const where: HandsWhere = {
            botId,
            matrixUserId: person.matrixUserId,
            room,
            userId: person.uuid,
            isGuest: person.isGuest,
        };
        // The record never keeps what an App answered
        const [kept] = text.split(' What the tool said');
        return (await this.host.hear(where, text, kept, true)) ? { taken: true } : null;
    }

    /** A line kept with the person's chat (a report): the loop that is already talking with them learns of it too. */
    told(botId: string, matrixUserId: string, words: string): void {
        this.host.told(botId, matrixUserId, words);
    }

    /** A card ended without its action running: read with what comes next, never a turn of its own. */
    cardUnused(botId: string, room: string, title: string): void {
        const news = `[The card "${title.replace(/"/g, "'")}" ended without a yes, so nothing of it was done.]`;
        void this.host.hear({ botId, room, matrixUserId: '' }, news, news, false);
    }

    private async countReply(where: HandsWhere, eventId: string, jobId?: string): Promise<void> {
        try {
            const config = await this.deps.people.config(where.botId);
            if (!config) return;
            await this.deps.ai.recordHandsReply(
                { botId: where.botId, providerId: config.providerId, asker: where.userId, isGuest: where.isGuest, roomUrl: config.roomUrl },
                eventId,
                jobId
            );
        } catch (error) {
            console.warn('[BrickHands] a reply could not be counted:', error instanceof Error ? error.message : 'unknown');
        }
    }

    private async brick(where: HandsWhere, job: () => HandsJobRef | undefined): Promise<HandsBrick | null> {
        const { botId, matrixUserId, room } = where;
        const key = `${botId}:${room}`;
        const known = this.persons.get(key);
        const uuid = where.userId ?? known?.uuid;
        if (!uuid) return null;
        const person: HandsPerson = {
            matrixUserId,
            uuid,
            name: known?.name ?? null,
            isGuest: where.isGuest ?? known?.isGuest ?? false,
        };
        const config = await this.deps.people.config(botId);
        if (!config) return null;
        const playerId = await this.deps.people.ready(botId, person, room);
        const { ai, people, surface } = this.deps;
        const ask = {
            botId,
            providerId: config.providerId,
            asker: uuid,
            isGuest: person.isGuest,
            roomUrl: config.roomUrl,
        };
        const [model, extra] = await Promise.all([
            brickModel(ai, ask, job),
            ai.handsExtras(botId, playerId, config.providerId, 'matrix-dm', config.toolTimeoutSeconds),
        ]);
        return {
            model,
            extra,
            scripts: COMPUTER_SCRIPTS,
            instructions: config.instructions,
            refresh: async () => {
                const now = await this.deps.people.config(botId);
                if (!now) throw new Error('the Brick could not be read');
                return {
                    extra: await ai.handsExtras(botId, playerId, now.providerId, 'matrix-dm', now.toolTimeoutSeconds),
                    instructions: now.instructions,
                };
            },
            history: people.history(botId, playerId),
            chat: {
                say: async (text, files, id) => {
                    const words = text.trim() ? text : files.map((f) => f.name).join(', ');
                    // Built once: a second try sends the same reply, with what went with it
                    const reply = this.unsent.get(id) ?? (await people.reply(botId, person, playerId, words, room));
                    this.unsent.set(id, reply);
                    // A fixed sentence goes out with its name, so the game words it in the person's language
                    const fixed = fixedWords(reply.text);
                    if (fixed) reply.computerWords = fixed;
                    const spoke = await surface.deliver(botId, matrixUserId, room, reply, `hands:${id}`, files.length ? files.map(attached) : undefined);
                    if (spoke.ok === false) throw new Error(`the chat did not take it (${spoke.reason})`);
                    if (spoke.files?.missed.some((file) => file.again)) throw new Error('a file did not reach the chat');
                    this.unsent.delete(id);
                    this.waiting.get(key)?.(spoke.eventId);
                },
                answered: (ref, jobId) => void this.countReply(where, ref, jobId),
                kept: (jobId) => this.jobKept.get(key)?.(jobId),
                mark: async (what, jobId, id, steps) => {
                    const shown = await surface.mark(botId, matrixUserId, room, { jobId, what, ...(steps === undefined ? {} : { steps }) }, id);
                    if (shown.ok === false) throw new Error(`the chat did not take it (${shown.reason})`);
                },
                approve: (click, signal) =>
                    surface.approve(
                        {
                            botId,
                            roomId: room,
                            person: { uuid, matrixUserId, isGuest: person.isGuest },
                        },
                        click,
                        signal
                    ),
            },
        };
    }
}
