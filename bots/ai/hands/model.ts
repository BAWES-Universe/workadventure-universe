/** The Brick's own model, as its loop calls it: the bot server's providers, keys and usage records (ai/AIService). */
import type { AIService } from '../AIService';
import type { HandsModel, Turn } from './types';
import { HandsUse, type HandsAsk } from './use';

export type HandsAi = Pick<AIService, 'handsSees' | 'streamHandsCall' | 'recordHandsAnswer'>;

/** `jobId`: the computer job the work runs under, once there is one; it goes on the usage row. */
export async function brickModel(ai: HandsAi, ask: HandsAsk, jobId: () => string | undefined = () => undefined): Promise<HandsModel> {
    let use = new HandsUse();
    return {
        sees: await ai.handsSees(ask),
        stream: (system: string, turns: Turn[], tools: unknown[], signal: AbortSignal) =>
            ai.streamHandsCall(ask, use, system, turns as unknown as Record<string, unknown>[], tools, signal),
        settle: () => {
            const answer = use;
            use = new HandsUse();
            void ai.recordHandsAnswer(ask, answer, jobId());
        },
    };
}
