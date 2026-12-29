import { describe, expect, it, vi } from 'vitest';
import { AIService } from '../ai/AIService';

/** A held "yes" in a bubble is judged with who is beside: with others there, it must not send. */
function answer(beside: boolean) {
    const spokenAnswer = vi.fn(async () => 'yes' as const);
    const approvals = {
        newRequest: vi.fn(),
        touch: vi.fn(),
        shownSince: () => false,
        answerQuestionByMessage: vi.fn(async () => undefined),
        waitingLabel: () => 'Send the email',
        spokenAnswer,
    };
    const service = { approvals, chatCallFor: () => ({ person: { signedIn: true, identifier: 'uuid-sara', name: 'Sara' } }) };
    const botClient = { answersHeld: () => true, othersBeside: () => beside };
    const whileCardWaits = (AIService.prototype as unknown as { whileCardWaits: (...args: unknown[]) => Promise<unknown> }).whileCardWaits;
    return { done: whileCardWaits.call(service, 'bot', 7, 'yes', 'provider', 'room', botClient), spokenAnswer };
}

describe('a held yes while a card waits in a bubble', () => {
    it('says that others are beside the person', async () => {
        const { done, spokenAnswer } = answer(true);
        await done;
        expect(spokenAnswer).toHaveBeenCalledWith('bot', 'room', expect.anything(), 'yes', expect.objectContaining({ company: true }));
    });

    it('says nothing of the kind when they are alone with the Brick', async () => {
        const { done, spokenAnswer } = answer(false);
        await done;
        expect((spokenAnswer.mock.calls[0] as unknown[])[4] ?? {}).not.toHaveProperty('company', true);
    });
});
