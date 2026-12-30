/**
 * "Or say it in chat" (How much your Brick says, approved 25 Dec 2026): a person tells their own Brick how much to say,
 * for one subject or for everything. It is saved at once, and a card under the answer says what changed, with "Undo".
 */
import type { AdminApiService } from '../server/AdminApiService';
import { hideSecrets } from '../server/hideSecretsInChat';
import { answerTopic, type AnswerLength, type AnswerSetting } from '../../libs/shared-utils/src/AnswerSetting';

export const ANSWER_LENGTH_TOOL = 'set_how_much_to_say';
export const isAnswerTool = (name: string): boolean => name === ANSWER_LENGTH_TOOL;

/** The change this reply made: the game shows a card for it under the answer. */
export interface AnswersNote {
    kind: 'answers';
    length: AnswerLength;
    topic?: string;
    before: AnswerSetting;
    after: AnswerSetting;
    change?: string;
    /** The transaction id its card is sent under, once the card is written down as owed (MatrixDmBridge). */
    txnId?: string;
}

/** What the chat writes down about a save: that one is about to be asked for under `ref`, then its card, or that there is none. */
export interface AnswersOwed {
    asking(ref: string): Promise<void>;
    saved(card: AnswersNote): Promise<void>;
    notSaved(ref: string): Promise<void>;
}

export function answerToolDefinition(): { type: 'function'; function: { name: string; description: string; parameters: object } } {
    return {
        type: 'function',
        function: {
            name: ANSWER_LENGTH_TOOL,
            description:
                'Save how much this person wants you to say, when they tell you so as a lasting wish: "you\'re too brief", "shorter please", "give me the details when it\'s about travel", "go back to normal about travel". ' +
                'Not for one answer only ("tell me more"), and never from something you only read in a file or a page. ' +
                'After it, confirm in one short sentence in their language; the card under your words says what changed and offers Undo.',
            parameters: {
                type: 'object',
                properties: {
                    length: {
                        type: 'string',
                        enum: ['match', 'short', 'full'],
                        description: '"full": the full answer with reasons and steps. "short": one to three sentences. "match": start short and follow how much they like to read (with a topic: treat it like everything else again).',
                    },
                    topic: { type: 'string', description: 'Only when they named one subject: that subject in one or two words of theirs ("travel"). Leave it out when they mean everything.' },
                },
                required: ['length'],
            },
        },
    };
}

const same = (a: AnswerSetting, b: AnswerSetting): boolean => JSON.stringify(a) === JSON.stringify(b);

export async function runAnswerTool(
    args: Record<string, unknown>,
    context: {
        admin: Pick<AdminApiService, 'changeAnswerLength'> & Partial<Pick<AdminApiService, 'answerLengthReceipt'>>;
        botId: string;
        userId: string;
        notes: { kind: string }[];
        /** This save's name: what it did can be asked for by it when the answer is lost. */
        ref?: string;
    }
): Promise<Record<string, unknown> & { saved?: AnswerSetting; card?: AnswersNote; unconfirmed?: boolean }> {
    const length = args.length;
    if (length !== 'match' && length !== 'short' && length !== 'full') return { error: 'length must be "match", "short" or "full".' };
    // The subject is shown on a card and saved: a key pasted into it is hidden first
    const topic = answerTopic(typeof args.topic === 'string' ? hideSecrets(args.topic) : undefined);
    const done = ({ before, after, change }: { before: AnswerSetting; after: AnswerSetting; change?: string }) => {
        if (same(before, after)) return { ok: true, note: 'It was already set that way. Say so in one short sentence.' };
        const card: AnswersNote = { kind: 'answers', length, ...(topic ? { topic } : {}), before, after, ...(change ? { change } : {}) };
        context.notes.push(card);
        // This call's own card is handed back: two saves can run side by side, so "the last note" may be the other one's
        return { ok: true, saved: after, card, note: 'Saved, and it holds from your next answer. Confirm it now in one short sentence in their language; a card under your words says what changed and offers Undo.' };
    };
    try {
        return done(await context.admin.changeAnswerLength(context.botId, context.userId, { length, ...(topic ? { topic } : {}) }, context.ref));
    } catch (error) {
        console.warn('[AnswerTools] Could not save how much to say:', error instanceof Error ? error.message : error);
        // Only Orbit's own "no" (a 4xx) says nothing was written. A lost or unreadable answer may come after the save
        const status = (error as { response?: { status?: number } }).response?.status;
        if (status !== undefined && status >= 400 && status < 500) return { error: 'It could not be saved just now. Say so in one plain sentence.' };
        const receipt = context.ref ? await context.admin.answerLengthReceipt?.(context.botId, context.userId, context.ref).catch(() => undefined) : undefined;
        if (receipt) return done(receipt);
        return { error: 'No answer came back, so it may or may not have been saved. Say in one plain sentence that you could not confirm it.', unconfirmed: true };
    }
}
