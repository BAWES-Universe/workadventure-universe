/** The Brick's own model, as its loop calls it: the bot server's providers, keys and usage records (ai/AIService). */
import { randomUUID } from 'node:crypto';
import type { AIService } from '../AIService';
import { HandsBooks, type HandsJobRef } from './books';
import { COMPUTER_TOOLS } from './tools';
import type { HandsModel, Turn } from './types';
import { HandsUse, type HandsAsk } from './use';

export type HandsAi = Pick<
    AIService,
    'handsSees' | 'streamHandsCall' | 'authorizeHandsCall' | 'settleHandsCall' | 'releaseHandsCall' | 'recordHandsChat' | 'recordHandsHealth'
>;

/** `job`: the computer job the work runs under, once there is one. */
export async function brickModel(ai: HandsAi, ask: HandsAsk, job: () => HandsJobRef | undefined = () => undefined): Promise<HandsModel> {
    const books = new HandsBooks(ai, ask, job);
    return {
        sees: await ai.handsSees(ask),
        async *stream(system: string, turns: Turn[], tools: unknown[], signal: AbortSignal, purpose: string) {
            const use = new HandsUse();
            const callId = randomUUID();
            const newMessage = purpose !== 'continue';
            let room: HandsJobRef | 'chat' | undefined;
            const called = new Map<string, { name: string; arguments: string }>();
            try {
                const chunks = ai.streamHandsCall(ask, use, system, turns as unknown as Record<string, unknown>[], tools, signal, async (estimate) => {
                    room = await books.before(callId, use, estimate, newMessage);
                });
                for await (const chunk of chunks) {
                    for (const piece of chunk.toolCalls ?? []) {
                        const id = piece.id || [...called.keys()].pop() || '';
                        const known = called.get(id) ?? { name: '', arguments: '' };
                        called.set(id, { name: piece.name || known.name, arguments: piece.began ? known.arguments : known.arguments + (piece.arguments ?? '') });
                    }
                    yield chunk;
                }
            } finally {
                use.cut = signal.aborted;
                const usedComputer = [...called.values()].some((c) => COMPUTER_TOOLS.has(c.name) || (c.name === 'send' && c.arguments.includes('"files"')));
                books.after({ callId, use, room, usedComputer, newMessage });
            }
        },
        settle: () => books.finish(),
    };
}
