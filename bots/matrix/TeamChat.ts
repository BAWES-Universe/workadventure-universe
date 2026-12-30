/**
 * What is said in a shared Brick's team chat, and when the Brick answers it.
 *
 * Everyone in the Brick reads everything here, so an answer is made from what the team can see and nothing else: the Brick's
 * instructions, what was said in this chat and the files shared in it. Nobody's own chat, memory, Apps, computer or tasks are
 * part of it, not even the holder's. Whoever asks pays for the answer.
 *
 * The Brick answers when it is spoken to (its name, a reply to it, the next thing someone says right after it answered them,
 * a file with a question) and keeps quiet while people talk among themselves. Alone in the chat, a person is always answered.
 */
import { forwardedOf } from './Forwarded';
import { postAnswer, type PostTurn, type TeamDraft, type TeamPosts } from '../ai/TeamPostTools';
import { TEAM_CARD_KEY, type TeamCard } from '../ai/TeamNoteTools';
import type { BotConfiguration } from '../server/AdminApiService';
import type { ReplyLimitReached } from '../ai/types';
import type { MatrixEvent, EventHooks } from './MatrixAppServiceRouter';
import { detectLanguage, type BotNoteState, type NoteLanguage } from './BotStatusNotes';
import { holdsAKeyAnywhere, keyInChatReply, KEY_REDACTED_FIELD } from './KeyInChat';
import type { TeamPerson, TeamRooms } from './TeamRooms';
import type { DmAttachment } from '../server/DmReplyService';

/** On an answer of the Brick: whose message it answers, so their next words are taken as meant for it. */
export const TEAM_FOR_KEY = 'universe.team_for';
/** On words someone brought from their own chat with the Brick, with their yes: `{ by }` is that person. */
export const TEAM_SHARED_KEY = 'universe.team_shared';

export const TEAM_HELD_LINE = "Someone in this chat can't use this Brick any more, so I'm holding my answer until they're out.";
export const TEAM_TROUBLE_LINE = "I couldn't answer that just now. Ask me again in a moment.";

/** How much of the chat an answer reads. */
export const TEAM_HISTORY = 40;
const FOLLOW_UP_MS = 2 * 60 * 1000;
const OWN_FILES_MS = 5 * 60 * 1000;
const FILES_MAX = 4;
const LINE_MAX = 2000;

const FILE_TYPES: Record<string, string> = { 'm.image': 'photo', 'm.video': 'video', 'm.audio': 'audio', 'm.file': 'file' };
const THANKS = /^(thanks?( you)?( so much)?|thank you|thx|ty|ok(ay)?|cool|nice|great|perfect|love it|got it|👍|❤️|🙏|🔥|😂|شكرا|شكراً|تمام|ممتاز|حلو)[\s!.]*$/i;
const ASKS = /[?؟]/;

export interface TeamLine {
    who: string;
    text: string;
}

export interface TeamAsk {
    botId: string;
    roomId: string;
    postTurn?: PostTurn;
    config: BotConfiguration;
    asker: { uuid: string; name: string; matrixUserId: string };
    /** Everyone in the Brick, by name. */
    team: string[];
    history: TeamLine[];
    text: string;
    attachments: DmAttachment[];
    /** The message they replied to, when they did. */
    replyingTo?: TeamLine;
}

export type TeamAnswer = { text: string; card?: TeamCard } | { limit: ReplyLimitReached } | { resting: string } | { failed: true };

export interface TeamChatBridge {
    botUserId(botId: string): string;
    isBot(matrixUserId: string): boolean;
    /** Sends as the Brick, or nothing once its purge began. */
    send(botId: string, roomId: string, content: Record<string, unknown>): Promise<string | undefined>;
    typing(botId: string, roomId: string, on: boolean): Promise<void>;
    getBotConfig(botId: string): Promise<BotConfiguration | null>;
    sendNote(botId: string, roomId: string, state: BotNoteState, language: NoteLanguage, config: BotConfiguration): Promise<unknown>;
    /** The last messages of the room, oldest first. */
    history(botId: string, roomId: string, limit: number): Promise<MatrixEvent[]>;
    /** One message of the room by its id: null when there is none, throws when it cannot be asked just now. */
    event(botId: string, roomId: string, eventId: string): Promise<MatrixEvent | null>;
    /** A message's words and files, as the Brick reads them. */
    read(botId: string, content: Record<string, any>): Promise<{ text: string; attachments: DmAttachment[]; failed?: boolean; note?: { data: Buffer; filename: string; seconds?: number } }>;
    /** The words of a voice note, heard on the sender's own allowance; null when it could not be heard. */
    hear(botId: string, event: MatrixEvent, note: { data: Buffer; filename: string; seconds?: number }, sender: { userId: string }): Promise<string | null>;
    teamPosts?(botId: string, userUuid: string, roomId: string, draft: TeamDraft): Promise<TeamPosts>;
    reply(botId: string, ask: TeamAsk): Promise<TeamAnswer | null>;
}

const clip = (text: string): string => (text.length > LINE_MAX ? `${text.slice(0, LINE_MAX)}…` : text);

/** A message without the quoted lines a reply starts with. */
const unquoted = (body: string): string => body.replace(/^(> .*\n?)+\n?/, '').trim();

const repliedId = (content: Record<string, any>): string | undefined => {
    const id = content['m.relates_to']?.['m.in_reply_to']?.event_id;
    return typeof id === 'string' && id ? id : undefined;
};

const isFile = (event: MatrixEvent): boolean => event.type === 'm.room.message' && !!FILE_TYPES[event.content?.msgtype] && typeof event.content?.url === 'string';

const teamPhoto = (event: MatrixEvent, roomId: string): boolean => event.room_id === roomId && isFile(event) &&
    event.content.msgtype === 'm.image' && event.content.url.startsWith('mxc://') && !event.unsigned?.redacted_because;

/** Only plain words typed as a direct reply to a photo. No quotes, formatted substitutions, forwards or edits. */
function requestedCaption(event: MatrixEvent, photo: MatrixEvent | undefined): string | null {
    const c = event.content;
    if (!photo || !teamPhoto(photo, event.room_id) || !photo.event_id || repliedId(c) !== photo.event_id ||
        !event.event_id || event.type !== 'm.room.message' || event.unsigned?.redacted_because || event.unsigned?.['m.relations']?.['m.replace'] ||
        c.msgtype !== 'm.text' || typeof c.body !== 'string' || (c.formatted_body !== undefined && c.formatted_body !== c.body) ||
        Object.keys(c).some((key) => !['msgtype', 'body', 'formatted_body', 'm.relates_to'].includes(key)) ||
        Object.keys(c['m.relates_to']).length !== 1 || Object.keys(c['m.relates_to']['m.in_reply_to']).length !== 1) return null;
    const caption = /^(?:Post on Instagram|انشر على إنستغرام): (.{1,4000})$/iu.exec(c.body)?.[1];
    return caption && caption.trim() === caption && caption.length <= 4000 ? caption : null;
}

/** The words a person typed: a file's name is not words, its caption is. */
export function typedWords(content: Record<string, any>): string {
    const body = typeof content.body === 'string' ? content.body : '';
    if (FILE_TYPES[content.msgtype]) return typeof content.filename === 'string' && content.filename !== body ? body.trim() : '';
    return unquoted(body);
}

export function namesIt(text: string, name: string): boolean {
    const wanted = name.trim().toLocaleLowerCase();
    const said = text.toLocaleLowerCase();
    const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    if (wanted && new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'u').test(said)) return true;
    // "Brick, …" or "hey brick …": what people call it when its own name is longer
    return /^(hey\s+|hi\s+|يا\s*)?@?brick([^\p{L}\p{N}]|$)/u.test(said.trim());
}

/** Whether this message is meant for the Brick. `before` is what was said before it, oldest first. */
export function spokenTo(input: { event: MatrixEvent; before: MatrixEvent[]; botUserId: string; name: string; alone: boolean; repliedSender?: string }): boolean {
    const { event, before, botUserId, name, alone, repliedSender } = input;
    if (alone) return true;
    const content = event.content ?? {};
    const mentioned = content['m.mentions']?.user_ids;
    if (Array.isArray(mentioned) && mentioned.includes(botUserId)) return true;
    if (repliedSender === botUserId) return true;
    const words = typedWords(content);
    if (namesIt(words, name)) return true;
    // A reply to a teammate is between them, unless it names the Brick
    if (repliedSender) return false;
    if (THANKS.test(words)) return false;
    const said = before.filter((one) => one.type === 'm.room.message' && one.content?.msgtype !== 'm.notice' && !one.content?.['m.new_content']);
    const at = event.origin_server_ts ?? Date.now();
    // Right after the Brick answered them: their next words are for it
    const last = said[said.length - 1];
    if (words && last?.sender === botUserId && last.content?.[TEAM_FOR_KEY] === event.sender && at - (last.origin_server_ts ?? 0) <= FOLLOW_UP_MS) return true;
    // A file with a question: their own file just before, or in this very message
    return ASKS.test(words) && (isFile(event) || ownFiles(said, event).length > 0);
}

/** The files this person sent right before this message, with nobody speaking in between. */
export function ownFiles(before: MatrixEvent[], event: MatrixEvent): MatrixEvent[] {
    const at = event.origin_server_ts ?? Date.now();
    const found: MatrixEvent[] = [];
    for (let i = before.length - 1; i >= 0 && found.length < FILES_MAX; i--) {
        const one = before[i];
        if (one.type !== 'm.room.message' || one.content?.msgtype === 'm.notice') continue;
        if (one.sender !== event.sender || at - (one.origin_server_ts ?? 0) > OWN_FILES_MS || !isFile(one)) break;
        found.unshift(one);
    }
    return found;
}

/** A message as it reads now: with its writer's latest edit, from the history or as the server hands it over with the message. */
export function asEdited(event: MatrixEvent, history: MatrixEvent[]): MatrixEvent {
    let latest: MatrixEvent | undefined;
    const bundled = event.unsigned?.['m.relations']?.['m.replace'] as MatrixEvent | undefined;
    const later = history.filter((one) => one.content?.['m.relates_to']?.rel_type === 'm.replace' && one.content['m.relates_to'].event_id === event.event_id);
    for (const edit of [...(bundled ? [bundled] : []), ...later]) {
        // Only the writer's own edit counts
        if (edit.sender !== event.sender || !edit.content?.['m.new_content']) continue;
        if (!latest || (edit.origin_server_ts ?? 0) >= (latest.origin_server_ts ?? 0)) latest = edit;
    }
    return latest ? { ...event, content: latest.content['m.new_content'] } : event;
}

/** The chat as lines of "who: what", with edits applied and the Brick's notes left out. */
export function teamLines(events: MatrixEvent[], people: TeamPerson[], botUserId: string, brickName: string): TeamLine[] {
    const names = new Map(people.flatMap((person) => (person.chatId ? [[person.chatId, person.name] as const] : [])));
    const edits = new Map<string, Record<string, any>>();
    for (const event of events) {
        const relates = event.content?.['m.relates_to'];
        // Only the writer's own edit counts
        const original = relates?.rel_type === 'm.replace' ? events.find((one) => one.event_id === relates.event_id) : undefined;
        if (original && original.sender === event.sender && event.content?.['m.new_content']) edits.set(original.event_id, event.content['m.new_content']);
    }
    return events.flatMap((event): TeamLine[] => {
        if (event.type !== 'm.room.message' || event.content?.['m.relates_to']?.rel_type === 'm.replace') return [];
        const content = edits.get(event.event_id) ?? event.content ?? {};
        if (content.msgtype === 'm.notice' || typeof content.body !== 'string') return [];
        const who = event.sender === botUserId ? brickName : (names.get(event.sender) ?? 'Someone who left');
        const kind = FILE_TYPES[content.msgtype];
        const words = typedWords(content);
        const text = kind ? `[sent a ${kind}: ${String(content.filename ?? content.body)}]${words ? ` ${words}` : ''}` : words;
        return text ? [{ who, text: clip(text) }] : [];
    });
}

export class TeamChat {
    constructor(private rooms: TeamRooms, private bridge: TeamChatBridge) {}

    /** The Brick whose team chat this room is, or null. Throws when Orbit cannot say just now: that is not a "no". */
    botFor(roomId: string): Promise<string | null> {
        return this.rooms.botFor(roomId);
    }

    private say(botId: string, roomId: string, body: string, extra: Record<string, unknown> = {}, msgtype = 'm.text'): Promise<string | undefined> {
        return this.bridge.send(botId, roomId, { msgtype, body, ...extra });
    }

    /** Whatever cannot be looked up before the model is asked throws, so the message is tried again. */
    async onMessage(botId: string, event: MatrixEvent, hooks?: EventHooks): Promise<void> {
        const roomId = event.room_id;
        const content = event.content ?? {};
        const config = await this.bridge.getBotConfig(botId);
        if (!config?.brick || config.brick.deleted) return;
        const state = await this.rooms.check(botId, roomId);
        if (!state || state.roster.botId !== botId) return;
        const speaker = state.roster.people.find((person) => person.chatId === event.sender);
        if (!speaker) return;
        const language = detectLanguage(String(content.body ?? ''));
        // A key, password or login code in the team chat is read by everyone: said at once, whoever it was for
        if (content[KEY_REDACTED_FIELD] === true || holdsAKeyAnywhere(content)) {
            await this.say(botId, roomId, keyInChatReply(language)).catch(() => undefined);
            return;
        }
        const botUserId = this.bridge.botUserId(botId);
        const name = state.roster.name;
        const all = await this.bridge.history(botId, roomId, TEAM_HISTORY);
        const at = all.findIndex((one) => one.event_id === event.event_id);
        const before = at >= 0 ? all.slice(0, at) : all.filter((one) => (one.origin_server_ts ?? 0) <= (event.origin_server_ts ?? Date.now()));
        const repliedTo = repliedId(content);
        // A reply can point further back than the history an answer reads
        const replied = repliedTo ? (before.find((one) => one.event_id === repliedTo) ?? (await this.bridge.event(botId, roomId, repliedTo)) ?? undefined) : undefined;
        // Alone in the chat (nobody else has come in yet), everything said is said to the Brick
        const alone = state.joined.every((member) => member === event.sender);
        const caption = this.bridge.isBot(event.sender) ? null : requestedCaption(event, replied);
        if (!caption && !spokenTo({ event, before, botUserId, name, alone, repliedSender: replied?.sender })) return;
        if (state.blocked) {
            await this.say(botId, roomId, TEAM_HELD_LINE, {}, 'm.notice');
            return;
        }
        if (config.enabled === false) {
            await this.bridge.sendNote(botId, roomId, 'resting', language, config);
            return;
        }
        if (!config.aiProviderRef) {
            await this.bridge.sendNote(botId, roomId, 'unready', language, config);
            return;
        }

        if (caption && replied && this.bridge.teamPosts) {
            // The command bypasses the model. Re-read the exact reply, photo and current standing before committing it.
            const [original, photo] = await Promise.all([
                this.bridge.event(botId, roomId, event.event_id),
                this.bridge.event(botId, roomId, replied.event_id),
            ]);
            if (!original || !photo || original.sender !== event.sender || original.event_id !== event.event_id ||
                original.room_id !== roomId || photo.event_id !== replied.event_id || photo.content?.url !== replied.content.url ||
                requestedCaption(original, photo) !== caption || all.some((one) => one.sender === event.sender &&
                    one.content?.['m.relates_to']?.rel_type === 'm.replace' && one.content['m.relates_to'].event_id === event.event_id)) return;
            const current = await this.rooms.check(botId, roomId);
            const actor = current?.roster.people.find((one) => one.chatId === event.sender && one.uuid === speaker.uuid);
            if (!actor || !current || current.roster.botId !== botId || current.blocked || !current.roster.shared || !current.joined.includes(event.sender)) return;
            const draft: TeamDraft = {
                action: 'draft', appId: 'instagram', text: caption, imageEventId: photo.event_id, requestId: original.event_id,
                ...(speaker.part === 'runs' && actor.part === 'runs' ? { confirmed: true } : {}),
            };
            const answer = await this.bridge.teamPosts(botId, actor.uuid, roomId, draft)
                .then((view) => postAnswer(botId, view), () => ({ failed: true } as const));
            return this.respond(botId, event, speaker, answer, hooks);
        }
        await this.bridge.typing(botId, roomId, true);
        const typing = setInterval(() => void this.bridge.typing(botId, roomId, true), 20_000);
        try {
            const read = await this.bridge.read(botId, content);
            let text = read.text;
            if (read.note) {
                const heard = await this.bridge.hear(botId, event, read.note, { userId: speaker.uuid });
                if (heard === null) return;
                if (heard) text = text ? `${text}\n[Voice note] ${heard}` : `[Voice note] ${heard}`;
            }
            const forward = forwardedOf(content);
            const asked = forward ? forward.note : read.note ? text : typedWords(content);
            const attachments = [...read.attachments];
            // What they are asking about: the message they replied to, or their own files just before
            const about = replied && isFile(replied) ? [replied] : attachments.length === 0 ? ownFiles(before, event) : [];
            for (const file of about) {
                if (attachments.length >= FILES_MAX) break;
                attachments.push(...(await this.bridge.read(botId, file.content)).attachments);
            }
            // A photo can be selected only from the event, a direct reply or this speaker's preceding files.
            const photos = [event, ...about].filter((one) => teamPhoto(one, roomId));
            const postTurn: PostTurn | undefined = asked.trim() && event.event_id ? {
                eventId: event.event_id,
                at: event.origin_server_ts ?? Date.now(),
                ...(photos.length === 1 ? { imageEventId: photos[0].event_id } : {}),
                stillAllowed: async () => {
                    const current = await this.rooms.check(botId, roomId);
                    return current?.roster.botId === botId && !current.blocked && current.roster.shared && current.joined.includes(event.sender)
                        && current.roster.people.some((person) => person.uuid === speaker.uuid && person.chatId === event.sender);
                },
            } : undefined;
            if (!text && attachments.length === 0) {
                if (read.failed) await this.say(botId, roomId, TEAM_TROUBLE_LINE, {}, 'm.notice');
                return;
            }
            const replyingTo = replied ? teamLines([asEdited(replied, all)], state.roster.people, botUserId, name)[0] : undefined;
            // From here whoever asked pays for this message, so it is never handled a second time
            await hooks?.paid();
            const answer = await this.bridge.reply(botId, {
                botId,
                config,
                roomId,
                ...(postTurn ? { postTurn } : {}),
                asker: { uuid: speaker.uuid, name: speaker.name, matrixUserId: event.sender },
                team: state.roster.people.map((person) => person.name),
                history: teamLines(before, state.roster.people, botUserId, name),
                text,
                attachments,
                ...(replyingTo ? { replyingTo } : {}),
            });
            await this.respond(botId, event, speaker, answer, hooks);
        } finally {
            clearInterval(typing);
            await this.bridge.typing(botId, roomId, false);
        }
    }

    private async respond(botId: string, event: MatrixEvent, speaker: TeamPerson, answer: TeamAnswer | null, hooks?: EventHooks): Promise<void> {
        const roomId = event.room_id;
        let sent: string | undefined;
        if (!answer || 'failed' in answer) sent = await this.say(botId, roomId, TEAM_TROUBLE_LINE, {}, 'm.notice');
        else if ('limit' in answer) {
            const resets = new Date(answer.limit.resetsAt);
            const time = `${String(resets.getUTCHours()).padStart(2, '0')}:${String(resets.getUTCMinutes()).padStart(2, '0')} UTC`;
            sent = await this.say(botId, roomId, `${speaker.name}, you've used your replies for now. Ask me again at ${time}.`, {}, 'm.notice');
        } else {
            // Who is in the chat is looked at again right before the words go: someone may have left the Brick meanwhile
            const now = await this.rooms.check(botId, roomId);
            if (!now) return;
            if (now.blocked) sent = await this.say(botId, roomId, TEAM_HELD_LINE, {}, 'm.notice');
            else if (now.roster.people.some((person) => person.chatId === event.sender && person.uuid === speaker.uuid)) {
                const card = 'card' in answer && answer.card?.botId === botId ? answer.card : undefined;
                const shown = card?.kind === 'note' ? { ...card, askedBy: event.sender } : card;
                sent = await this.say(botId, roomId, 'resting' in answer ? answer.resting : answer.text, {
                    [TEAM_FOR_KEY]: event.sender,
                    ...(shown ? { [TEAM_CARD_KEY]: shown } : {}),
                });
            }
        }
        if (sent) await hooks?.answered?.(sent);
    }

    /* -------------------------- from a person's own chat -------------------------- */

    /** The team chat as this person may read it, from their own chat with the Brick. Null when there is none for them. */
    async read(botId: string, userUuid: string, limit = TEAM_HISTORY): Promise<{ name: string; people: string[]; lines: TeamLine[] } | null> {
        const state = await this.rooms.look(botId);
        if (!state || !state.roster.people.some((person) => person.uuid === userUuid)) return null;
        const botUserId = this.bridge.botUserId(botId);
        const events = await this.bridge.history(botId, state.roomId, limit);
        return { name: state.roster.name, people: state.roster.people.map((person) => person.name), lines: teamLines(events, state.roster.people, botUserId, state.roster.name) };
    }

    /** Puts words into the team chat that this person said yes to, exactly, in their own chat with the Brick. */
    async share(botId: string, userUuid: string, words: string): Promise<'sent' | 'no_team' | 'held' | 'failed'> {
        const state = await this.rooms.look(botId);
        const person = state?.roster.people.find((one) => one.uuid === userUuid);
        if (!state || !person || !state.roster.shared) return 'no_team';
        if (state.blocked) return 'held';
        const sent = await this.say(botId, state.roomId, `${person.name} shared this:\n\n${words}`, { [TEAM_SHARED_KEY]: { by: person.chatId } });
        return sent ? 'sent' : 'failed';
    }
}
