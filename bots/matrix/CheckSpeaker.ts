import type { BrickSpeaker } from '../server/BrickRunner';
import type { MatrixDmBridge } from './MatrixDmBridge';

/** Carry item names on this one chat event. Never forward the check's source records, or steps from a different kind of job. */
export function checkSpeaker(bridge: Pick<MatrixDmBridge, 'speakInDirectChat'>): BrickSpeaker {
    return {
        async say(brickId, matrixUserId, text, transactionId, extra) {
            const spoke = await bridge.speakInDirectChat(brickId, matrixUserId, text, transactionId, extra?.check ? { check: extra.check } : undefined);
            // A goal or reminder has no conversation it began in. A chat that turned it down is tried again.
            return 'eventId' in spoke ? spoke : { ok: false, reason: spoke.reason === 'origin_gone' || spoke.reason === 'refused' ? 'unsure' : spoke.reason };
        },
    };
}
