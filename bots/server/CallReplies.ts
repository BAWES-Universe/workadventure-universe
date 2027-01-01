import type { AskField } from '../mcp/ApprovalCard';
import { ASK_KEY } from '../mcp/ApprovalCard';
import type { CardSurface, ToolApprovals } from '../mcp/ToolApprovals';
import type { BotManager } from './BotManager';
import type { DmAttachment, DmPerson, DmReply, DmReplyHooks } from './DmReplyService';

/**
 * The longest the words of an answer wait to hear whether they are being said, before they go to the chat: a caller whose
 * audio is not connected is waited for much longer (BotSpeech), and the chat is not. Past this they go without the mic mark
 * (not known to have been said); what waits for the person's OK is named on them all the same.
 */
export const SAID_WAIT_MS = 2000;

type Reply = (botId: string, person: DmPerson, text: string, attachments: DmAttachment[], hooks: DmReplyHooks) => Promise<DmReply | null>;

/** The questions a Brick asks out loud before an action, and the answers to them (SpokenAsk). */
export type CallAsks = Pick<ToolApprovals, 'spokenAnswer' | 'spokenQuestion' | 'questionHeard'> & Partial<Pick<ToolApprovals, 'runningOutLoud' | 'spokenCard' | 'takeMake'>>;

/**
 * On the words a Brick answers with in a call that wait for the person's OK: what is to be OK'd, in one line. Orbit words the
 * notification of a locked phone from it (its push gateway reads this exact key).
 */
export const CALL_ASK_KEY = 'net.bawes.universe.call_ask';

/** As much of a card as the notification of a locked phone can show (Orbit's push gateway cuts there): no more of it is copied. */
const ASK_LINE_MAX = 120;

/** Whether it was said, as far as is known after `ms`: false when that is not known yet. */
function within(said: Promise<boolean>, ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
    return Promise.race([said, late]).finally(() => clearTimeout(timer));
}

/** The approval cards just put into direct chats, so a call's answer can say what it waits for. */
export function rememberingAsks(cards: CardSurface, now: () => number = Date.now) {
    const last = new Map<string, { at: number; line: string }>();
    return {
        cards: {
            say: (botId, roomId, text) => cards.say(botId, roomId, text),
            send: async (botId, roomId, content) => {
                const sent = await cards.send(botId, roomId, content);
                const ask = content[ASK_KEY] as AskField | undefined;
                // A new card only: a change to a card already there asks nothing new
                if (ask?.kind === 'approval' && !content['m.relates_to']) {
                    const details = ask.private ? '' : ask.lines.map((line) => (line.label ? `${line.label} ${line.text}` : line.text)).join(', ');
                    const line = details ? `${ask.title} · ${details}` : ask.title;
                    last.set(roomId, { at: now(), line: line.length > ASK_LINE_MAX ? `${line.slice(0, ASK_LINE_MAX - 1)}…` : line });
                    if (last.size > 500) last.delete(last.keys().next().value as string);
                }
                return sent;
            },
        } satisfies CardSurface,
        since: (roomId: string, at: number): string | undefined => {
            const card = last.get(roomId);
            return card && card.at >= at ? card.line : undefined;
        },
    };
}

/** What a spoken line goes on as, after the question the Brick asked aloud (if any) was answered with it. */
export interface SpokenLine {
    /** The words to say back instead of asking the model: the question once more, or that they should tap. */
    askedAgain?: DmReply;
    /** What a yes to a question about the computer goes on into the turn as, and what is still being done on an earlier yes. */
    carried: Pick<DmReplyHooks, 'saidYes' | 'newJobAsked' | 'runningOutLoud' | 'cardAfter'>;
    /** The new job card their line leaves to a tap: sent again after its answer. */
    offeredAgain?: DmReply['newJob'];
    /** Their yes to "shall I make it?", asked of their device: the id of what was asked (mcp/MakeAsks). */
    make?: string;
}

/** A line said out loud, in a call or into a device. `yes`: it approved what was asked, and nothing else is done with it. */
export async function takeSpokenLine(asks: CallAsks, botId: string, roomId: string, person: DmPerson, words: string, heard: Parameters<CallAsks['spokenAnswer']>[4]): Promise<'yes' | SpokenLine> {
    const line: SpokenLine = { carried: {} };
    // A plain yes to the question the Brick asked out loud is used up here: the model never reads it, so nothing runs twice
    const verdict = await asks.spokenAnswer(botId, roomId, person, words, heard);
    if (verdict === 'yes') return 'yes';
    if (typeof verdict === 'object') {
        // `make`: the question about making something once more, so that the device shows its buttons again
        if ('again' in verdict) line.askedAgain = { text: verdict.again, media: [], ...(verdict.newJob ? { newJob: verdict.newJob } : {}), ...(verdict.make ? { makeAsk: verdict.make } : {}) };
        else if ('newJobAgain' in verdict) {
            line.offeredAgain = verdict.newJobAgain;
            line.carried = { cardAfter: true };
        } else if (verdict.computer.kind === 'make') line.make = verdict.computer.id;
        else line.carried = { saidYes: verdict.computer, ...(verdict.computer.kind === 'newJob' ? { newJobAsked: { title: verdict.computer.title } } : {}) };
    }
    const running = asks.runningOutLoud?.(botId, roomId, person) ?? [];
    if (running.length) line.carried.runningOutLoud = running;
    return line;
}

function offerAgain(answer: DmReply, offeredAgain: DmReply['newJob']): void {
    if (!offeredAgain) return;
    if (!answer.newJob) answer.newJob = offeredAgain;
    // The answer's own card for the same job is that offer again: it keeps the key the first card starts under
    else if (answer.newJob.title === offeredAgain.title) answer.newJobSending = undefined;
}

/** A line said into the person's linked device (device/DeviceTurns): the call's steps for a spoken line, around the same reply. */
async function deviceLine(botId: string, person: DmPerson, text: string, attachments: DmAttachment[], hooks: DmReplyHooks, reply: Reply, asks?: CallAsks): Promise<DmReply | null> {
    // Stopped or unlinked: nothing is approved and no model is asked
    if (hooks.device!.live && !(await hooks.device!.live())) return { text: '', media: [], answeredTogether: false };
    let line: SpokenLine = { carried: {} };
    if (asks && hooks.roomId) {
        // Waited for from before the yes is taken, since what it sets off may end at once
        const card = asks.spokenCard?.(botId, hooks.roomId, person);
        if (card) hooks.device!.expect?.(card);
        const taken = await takeSpokenLine(asks, botId, hooks.roomId, person, text, { ...hooks.device!.heard, speechReported: true, via: hooks.via });
        if (taken === 'yes') return { text: '', media: [], answeredTogether: true, spokenYes: true };
        line = taken;
    }
    // Their yes to making it: made from their first words, and only what was asked about. Already answered: this line goes on
    const made = line.make ? asks?.takeMake?.(line.make) : undefined;
    if (made) return reply(botId, person, made.words, [], { ...hooks, make: { kind: made.kind, title: made.title, ...(made.artifactId ? { artifactId: made.artifactId } : {}) } });
    // Said back instead of the model, and not the question once more: it says that only a tap does it
    if (line.askedAgain && line.askedAgain.text !== asks?.spokenQuestion(botId, hooks.roomId!, person)) line.askedAgain.needsTap = true;
    const answer = line.askedAgain ?? (await reply(botId, person, text, attachments, { ...hooks, ...line.carried }));
    if (answer) offerAgain(answer, line.offeredAgain);
    return answer;
}

/**
 * A call with a bot is the person's direct chat with it, out loud (game #2004). While the call is live, the answer to a line
 * they said in it, and the bot's own follow-up after they allowed something, are also said in the call. Who may get an answer,
 * the reply limits and what is remembered are those of direct messages: nothing here changes them, but the call ends when the
 * person reaches their reply limit. A typed message is answered in the chat only.
 */
export function sayingCallReplies(calls: Pick<BotManager, 'callOf' | 'noteCallRoom' | 'hangUpCall'> & Partial<Pick<BotManager, 'callerInCompany'>>, reply: Reply, askedSince?: (roomId: string, at: number) => string | undefined, asks?: CallAsks): Reply {
    return async (botId, person, text, attachments, hooks) => {
        // Said into their linked device: the same spoken line as in a call, with no call to say the answer in
        if (hooks.device) return deviceLine(botId, person, text, attachments, hooks, reply, asks);
        const call = calls.callOf(botId, person.uuid);
        if (call && hooks.roomId) calls.noteCallRoom(botId, person.uuid, hooks.roomId);
        const spoken = hooks.spoken;
        if (!call || !(hooks.note || (spoken && call.client.heardInCall(call.spaceName, spoken.turnId, spoken.words)))) {
            return reply(botId, person, text, attachments, hooks);
        }
        let line: SpokenLine = { carried: {} };
        if (spoken && !hooks.note && asks && hooks.roomId) {
            const startedAt = call.client.spokenStartInCall?.(call.spaceName, spoken.turnId);
            const taken = await takeSpokenLine(asks, botId, hooks.roomId, person, spoken.words, {
                startedAt,
                ...call.client.spokenSpeechInCall?.(call.spaceName, spoken.turnId),
                // Someone walked up to the caller and the call goes on: their yes to a friend must not send
                ...(calls.callerInCompany?.(person.uuid, call, startedAt) ? { company: true } : {}),
            });
            if (taken === 'yes') return { text: '', media: [], answeredTogether: true };
            line = taken;
        }
        const { askedAgain, carried, offeredAgain } = line;
        const turn = call.client.startCallReply(call.spaceName);
        const startedAt = Date.now();
        const say = async (answer: DmReply): Promise<void> => {
            // The call may be over by now: a new one hears nothing of what was asked in the old one
            if (calls.callOf(botId, person.uuid)?.spaceName !== call.spaceName) return;
            // Nothing more will be answered for now, so nothing more is heard
            if (answer.replyLimit) return calls.hangUpCall(botId, person.uuid);
            if (!answer.text || answer.failed) return;
            // What waits for their OK goes on the words whether or not the voice says them (in time): the locked phone is told either way
            const waitsFor = hooks.roomId ? askedSince?.(hooks.roomId, startedAt) : undefined;
            if (waitsFor) answer.callAsk = waitsFor;
            // A yes counts only once the question was heard whole
            const room = hooks.roomId;
            const question = room ? asks?.spokenQuestion(botId, room, person) : undefined;
            if (turn && room && question && answer.text.includes(question)) {
                void turn.heardWhole(question).then((whole) => whole && asks!.questionHeard(botId, room, person, question));
            }
            // The mic mark says the words were said, so it goes only once that is known
            if (turn && (await within(answer.readItAll ? turn.say(answer.text, answer.mood, true) : turn.say(answer.text, answer.mood), SAID_WAIT_MS))) answer.spokenInCall = true;
        };
        try {
            const answer: DmReply | null = askedAgain ?? await reply(botId, person, text, attachments, { ...hooks, ...carried, onMoreWords: () => turn?.moreWords(), sayAnswer: say });
            if (answer) await say(answer);
            if (answer) offerAgain(answer, offeredAgain);
            return answer;
        } finally {
            turn?.done();
        }
    };
}
