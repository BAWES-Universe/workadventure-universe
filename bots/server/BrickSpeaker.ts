/** How the runner speaks in a person's chat: through the bridge, with what the message carries (its check field, its steps) handed on whole. */
import type { BrickSpeaker } from './BrickRunner';
import type { MatrixDmBridge } from '../matrix/MatrixDmBridge';

/** A goal or reminder has no conversation it began in and no result to keep: a chat that turned it down is tried again, as it always was. */
export function brickSpeaker(bridge: Pick<MatrixDmBridge, 'speakInDirectChat'>): BrickSpeaker {
    return {
        say: async (brickId, matrixUserId, text, transactionId, extra) => {
            const spoke = await bridge.speakInDirectChat(brickId, matrixUserId, text, transactionId, extra);
            return 'eventId' in spoke ? spoke : { ok: false, reason: spoke.reason === 'origin_gone' || spoke.reason === 'refused' ? 'unsure' : spoke.reason };
        },
    };
}
