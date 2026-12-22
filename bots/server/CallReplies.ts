import type { BotManager } from './BotManager';
import type { DmAttachment, DmPerson, DmReply, DmReplyHooks } from './DmReplyService';

type Reply = (botId: string, person: DmPerson, text: string, attachments: DmAttachment[], hooks: DmReplyHooks) => Promise<DmReply | null>;

/**
 * A call with a bot is the person's direct chat with it, out loud (game #2004). While the call is live, the answer to a line
 * they said in it, and the bot's own follow-up after they allowed something, are also said in the call. Who may get an answer,
 * the reply limits and what is remembered are those of direct messages: nothing here changes them. A typed message is
 * answered in the chat only.
 */
export function sayingCallReplies(calls: Pick<BotManager, 'callOf'>, reply: Reply): Reply {
    return async (botId, person, text, attachments, hooks) => {
        const call = calls.callOf(botId, person.uuid);
        const spoken = hooks.spoken;
        if (!call || !(hooks.note || (spoken && call.client.heardInCall(call.spaceName, spoken.turnId, spoken.words)))) {
            return reply(botId, person, text, attachments, hooks);
        }
        const turn = call.client.startCallReply(call.spaceName);
        const answer = await reply(botId, person, text, attachments, { ...hooks, onMoreWords: () => turn?.moreWords() });
        // The call may be over by now: a new one hears nothing of what was asked in the old one
        const stillOn = calls.callOf(botId, person.uuid)?.spaceName === call.spaceName;
        if (answer?.text && !answer.failed && stillOn && turn?.say(answer.text, answer.mood)) answer.spokenInCall = true;
        return answer;
    };
}
