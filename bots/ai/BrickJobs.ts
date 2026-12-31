/** A card asks the owner's game to display the current jobs. No job contents or figures travel with it. */
import type { BotPlayerMemory } from '../memory/ConversationMemory';
import type { AdminApiService, BotAccessPerson } from '../server/AdminApiService';
import type { BrickNote } from './BrickTools';
import type { ConfirmationQueue } from './ComputerTools';

export const SHOW_JOBS_TOOL = 'show_jobs';
export const SIDE_BY_SIDE = "While it works I can keep chatting and use your Apps. Another computer job waits its turn.";

function owns(owner: string | undefined, id: string | null | undefined): boolean {
    return !!id && !id.startsWith('temp-') && owner === id;
}

export function jobsToolDefinitions(ownerUuid?: string, asking?: BotAccessPerson) {
    if (!asking?.signedIn || !owns(ownerUuid, asking.identifier)) return [];
    return [{
        type: 'function' as const,
        function: {
            name: SHOW_JOBS_TOOL,
            description: 'Show the live jobs card. Call whenever you talk about your computer jobs from your notes, including when asked about working side by side. No need to list its rows. This card only displays jobs.',
            parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
    }];
}

function attach(notes: BrickNote[]) {
    if (!notes.some((note) => note.kind === 'jobs')) notes.push({ kind: 'jobs', at: Date.now() });
}

/** Called at dispatch for every computer tool, including read-only and refused calls with no status line. */
export function showJobs(memory: Pick<BotPlayerMemory, 'dmRoomId' | 'userUuid' | 'isGuest' | 'pendingBricks'> | undefined, ownerUuid: string | undefined, direct: boolean) {
    if (!direct || !memory?.dmRoomId || memory.isGuest !== false || !owns(ownerUuid, memory.userUuid)) {
        return { error: 'Only the owner can see these jobs in their own chat.' };
    }
    attach(memory.pendingBricks ??= []);
    return { shown: true, note: 'The jobs card goes with this reply. Keep your answer short and do not repeat the rows.' };
}

type Orbit = Pick<AdminApiService, 'jobsIntroduction'>;
type Reply = {
    admin?: Orbit;
    botId: string;
    brick?: { ownerUuid?: string; deleted?: boolean } | null;
    person: { uuid: string; isGuest: boolean };
    roomId?: string;
    bricks: BrickNote[];
    confirmations?: ConfirmationQueue;
    words: string;
    question?: string;
    lines: string[];
};

/**
 * MatrixEventInbox orders the room across servers. A delivery callback may still be saving the mark when
 * the next turn arrives. While that write is unconfirmed retry just the write, never the spoken line.
 */
// Match the bot configuration cache in DmReplyService.MAX_CACHED_CONFIGS.
const MAX_PENDING = 1000;
const unconfirmed = new Map<string, Promise<void>>();
const reading = new Set<string>();
function mark(admin: Orbit, botId: string, owner: string) {
    if (unconfirmed.has(botId)) return;
    const write = admin.jobsIntroduction(botId, owner, 'set')
        .then((result) => { if (result === 'told') unconfirmed.delete(botId); })
        .catch(() => undefined);
    unconfirmed.set(botId, write);
    if (unconfirmed.size > MAX_PENDING) unconfirmed.delete(unconfirmed.keys().next().value!);
}

export async function finishJobsReply(reply: Reply): Promise<string> {
    const { admin, botId, brick, person, roomId, bricks, confirmations, lines, words } = reply;
    if (!roomId || person.isGuest !== false || brick?.deleted || !owns(brick?.ownerUuid, person.uuid)) {
        for (let i = bricks.length - 1; i >= 0; --i) if (bricks[i].kind === 'jobs') bricks.splice(i, 1);
        return words;
    }
    const pending = unconfirmed.get(botId);
    if (admin && pending) {
        await pending;
        if (unconfirmed.get(botId) === pending) {
            unconfirmed.delete(botId);
            mark(admin, botId, person.uuid);
        }
    }
    if (lines.length) attach(bricks);
    if (!bricks.some((note) => note.kind === 'jobs')) return words;
    const arabic = /\p{Script=Arabic}/u.test(reply.question ?? "");
    const answer = words.trim() || lines.length ? words : arabic ? "هذه حالة مهامك الآن." : "Here's where things stand.";
    if (!admin || !confirmations?.notes?.().some((note) => note.state === 'started') || reading.has(botId) || unconfirmed.has(botId)) return answer;
    reading.add(botId);
    try {
        if (await admin.jobsIntroduction(botId, person.uuid, 'read') === 'new') {
            confirmations.afterDelivery(() => mark(admin, botId, person.uuid));
            lines.push(arabic ? 'يمكنني مواصلة الدردشة واستخدام تطبيقاتك أثناء العمل. تنتظر مهمة الكمبيوتر التالية دورها.' : SIDE_BY_SIDE);
        }
    } catch {
        // Orbit may not have this route yet. An unknown mark is never a reason to repeat the introduction.
    } finally {
        reading.delete(botId);
    }
    return answer;
}
