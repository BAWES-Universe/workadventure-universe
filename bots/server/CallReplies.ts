import { PaidFenceError } from '../matrix/MatrixEventInbox';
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
export type CallAsks = Pick<ToolApprovals, 'spokenAnswer' | 'spokenQuestion' | 'questionHeard'> & Partial<Pick<ToolApprovals, 'runningOutLoud'>>;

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

/**
 * A call with a bot is the person's direct chat with it, out loud (game #2004). While the call is live, the answer to a line
 * they said in it, and the bot's own follow-up after they allowed something, are also said in the call. Who may get an answer,
 * the reply limits and what is remembered are those of direct messages: nothing here changes them, but the call ends when the
 * person reaches their reply limit. A typed message is answered in the chat only.
 */
export function sayingCallReplies(calls: Pick<BotManager, 'callOf' | 'noteCallRoom' | 'hangUpCall'> & Partial<Pick<BotManager, 'callerInCompany'>>, reply: Reply, askedSince?: (roomId: string, at: number) => string | undefined, asks?: CallAsks): Reply {
    return async (botId, person, text, attachments, hooks) => {
        const call = calls.callOf(botId, person.uuid);
        if (call && hooks.roomId) calls.noteCallRoom(botId, person.uuid, hooks.roomId);
        const spoken = hooks.spoken;
        if (!call || !(hooks.note || (spoken && call.client.heardInCall(call.spaceName, spoken.turnId, spoken.words)))) {
            return reply(botId, person, text, attachments, hooks);
        }
        // A plain yes to the question the Brick asked out loud is used up here: the model never reads it, so nothing runs twice
        let askedAgain: DmReply | undefined;
        // What a yes to a question about the computer goes on into the turn as, and what is still being done on an earlier yes
        let carried: Pick<DmReplyHooks, 'saidYes' | 'newJobAsked' | 'runningOutLoud' | 'cardAfter'> = {};
        // The new job card their line leaves to a tap: sent again after its answer
        let offeredAgain: DmReply['newJob'];
        if (spoken && !hooks.note && asks && hooks.roomId) {
            const startedAt = call.client.spokenStartInCall?.(call.spaceName, spoken.turnId);
            const verdict = await asks.spokenAnswer(botId, hooks.roomId, person, spoken.words, {
                startedAt,
                ...call.client.spokenSpeechInCall?.(call.spaceName, spoken.turnId),
                // Someone walked up to the caller and the call goes on: their yes to a friend must not send
                ...(calls.callerInCompany?.(person.uuid, call, startedAt) ? { company: true } : {}),
            });
            if (verdict === 'yes') return { text: '', media: [], answeredTogether: true };
            if (typeof verdict === 'object') {
                if ('again' in verdict) askedAgain = { text: verdict.again, media: [], ...(verdict.newJob ? { newJob: verdict.newJob } : {}) };
                else if ('newJobAgain' in verdict) {
                    offeredAgain = verdict.newJobAgain;
                    carried = { cardAfter: true };
                } else carried = { saidYes: verdict.computer, ...(verdict.computer.kind === 'newJob' ? { newJobAsked: { title: verdict.computer.title } } : {}) };
            }
            const running = asks.runningOutLoud?.(botId, hooks.roomId, person) ?? [];
            if (running.length) carried.runningOutLoud = running;
        }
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
        // No answer came: the card still goes to the chat, after the line that says so
        const cardOnly = (newJob: NonNullable<DmReply['newJob']>): DmReply => ({ text: '', media: [], failed: true, newJob, newJobAlone: true });
        try {
            const answer: DmReply | null = askedAgain ?? await reply(botId, person, text, attachments, { ...hooks, ...carried, onMoreWords: () => turn?.moreWords(), sayAnswer: say });
            if (answer) await say(answer);
            if (offeredAgain) {
                if (!answer) return cardOnly(offeredAgain);
                if (!answer.text) {
                    // With no words of its own the offered card is the one that goes, whatever the answer holds
                    Object.assign(answer, { newJob: offeredAgain, newJobAlone: true, newJobSending: undefined, newJobDelivered: undefined });
                } else if (!answer.newJob) answer.newJob = offeredAgain;
                // The answer's own card for the same job is that offer again: it keeps the key the first card starts under
                else if (answer.newJob.title === offeredAgain.title) answer.newJobSending = undefined;
            }
            return answer;
        } catch (error) {
            // A paid-work fence that was not confirmed puts the line back as it was: that error goes on as it is
            if (!offeredAgain || error instanceof PaidFenceError) throw error;
            console.error(`[CallReplies] Bot ${botId} could not answer a spoken line:`, error instanceof Error ? error.message : error);
            return cardOnly(offeredAgain);
        } finally {
            turn?.done();
        }
    };
}
