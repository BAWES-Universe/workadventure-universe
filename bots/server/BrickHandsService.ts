/**
 * A person's direct messages with a Brick that has a computer go to the Brick's own loop (server/BrickHandsHost). This joins that
 * loop to the chat: what a message needs before it is taken, what the Brick is in that chat, and how its words and files get there.
 */
import { createHash } from 'node:crypto';
import { brickModel, type HandsAi } from '../ai/hands/model';
import type { Attachment } from '../ai/hands/BrickHands';
import type { HeldClick, HandsFile, Turn } from '../ai/hands/types';
import type { AIService } from '../ai/AIService';
import type { DmReply } from './DmReplyService';
import type { ClickPlace } from '../mcp/HandsClickCard';
import { BrickHandsHost, type HandsBrick, type HandsWhere, type HostOrbit } from './BrickHandsHost';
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
}

export interface BrickHandsServiceDeps {
    orbit: HostOrbit;
    ai: HandsAi & Pick<AIService, 'handsOn' | 'handsAllowance' | 'handsExtras'>;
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

export class BrickHandsService {
    readonly host: BrickHandsHost;
    /** Replies the chat has not taken yet, by the loop's own id. */
    private readonly unsent = new Map<string, DmReply>();
    /** Who is waiting for a chat's first words. */
    private readonly waiting = new Map<string, () => void>();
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

    /**
     * A message of a direct chat. Null: it is not the loop's (this person has no computer with this Brick), and is answered as before.
     * `files` is read only once the message is certainly taken.
     */
    async take(botId: string, person: HandsPerson, room: string, text: string, files: () => Promise<Attachment[]>): Promise<HandsTaken | null> {
        const key = `${botId}:${room}`;
        const already = this.host.working(botId, room);
        const playerId = await this.deps.people.ready(botId, person, room);
        // Work under way takes every message of its chat, also when the computer has just been turned off: it says how that ended
        if (!this.host.holds(botId, room) && !(await this.deps.ai.handsOn(botId, playerId))) return null;
        const config = await this.deps.people.config(botId);
        if (!config) return null;
        const allowance = await this.deps.ai.handsAllowance({
            botId,
            providerId: config.providerId,
            asker: person.uuid,
            isGuest: person.isGuest,
            roomUrl: config.roomUrl,
        });
        if (allowance) return allowance;
        this.persons.set(key, person);
        const where: HandsWhere = {
            botId,
            matrixUserId: person.matrixUserId,
            room,
            userId: person.uuid,
            isGuest: person.isGuest,
        };
        const carried = await files();
        let spoke!: () => void;
        const first = new Promise<void>((resolve) => (spoke = resolve));
        this.waiting.set(key, spoke);
        try {
            if (!(await this.host.say(where, text, carried))) return null;
            // Messages of a chat are answered one at a time: a message to work already under way never holds up the next one
            if (already) return { taken: true };
            let timer: ReturnType<typeof setTimeout> | undefined;
            const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, this.deps.firstWordsMs ?? FIRST_WORDS_MS)));
            await Promise.race([first, this.host.working(botId, room) ?? Promise.resolve(), late]);
            clearTimeout(timer);
            return { taken: true };
        } finally {
            if (this.waiting.get(key) === spoke) this.waiting.delete(key);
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

    /** A card ended without its action running: read with what comes next, never a turn of its own. */
    cardUnused(botId: string, room: string, title: string): void {
        const news = `[The card "${title.replace(/"/g, "'")}" ended without a yes, so nothing of it was done.]`;
        void this.host.hear({ botId, room, matrixUserId: '' }, news, news, false);
    }

    private async brick(where: HandsWhere, jobId: () => string | undefined): Promise<HandsBrick | null> {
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
            brickModel(ai, ask, jobId),
            ai.handsExtras(botId, playerId, config.providerId, 'matrix-dm', config.toolTimeoutSeconds),
        ]);
        return {
            model,
            extra,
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
                    const spoke = await surface.deliver(botId, matrixUserId, room, reply, `hands:${id}`, files.length ? files.map(attached) : undefined);
                    if (spoke.ok === false) throw new Error(`the chat did not take it (${spoke.reason})`);
                    if (spoke.files?.missed.some((file) => file.again)) throw new Error('a file did not reach the chat');
                    this.unsent.delete(id);
                    this.waiting.get(key)?.();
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
