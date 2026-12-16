/** Composition for the DM service. Supply the approved end-message formatter
 * and use the same clock and shutdown hook as BrickRunner in server/index.ts.
 * Never resolve credentials a second time for attribution. */
import type { AIService } from '../ai/AIService';
import type { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import type { TaskAppsDeps } from './BrickTaskApps';
import type { DmReplyService } from './DmReplyService';
import { instructionsFor } from './DmReplyService';
import { WorkApps } from './BrickWorkApps';
import { WorkClient } from './BrickWorkClient';
import { BrickWorkRunner, type WorkDeps } from './BrickWorkRunner';
import * as Sentry from '@sentry/node';

export function createBrickWorkService(
    adminApiUrl: string,
    ai: Pick<AIService, 'runBrickTask' | 'appToolsOf' | 'gate'>,
    dm: Pick<DmReplyService, 'getBotConfig'>,
    bridge: Pick<MatrixDmBridge, 'roomToSpeakIn' | 'speakInDirectChat'>,
    approvals: TaskAppsDeps['approvals'],
    describeEnd: WorkDeps['describeEnd']
) {
    const client = new WorkClient(adminApiUrl, () => process.env.BOT_SERVICE_TOKEN);
    const runner = new BrickWorkRunner({
        api: client,
        task: (input) => ai.runBrickTask(input),
        brick: async (id) => {
            const config = await dm.getBotConfig(id, true);
            if (!config?.brick) return null;
            return {
                name: config.name || 'Brick',
                instructions: instructionsFor(config),
                providerId: config.aiProviderRef ?? null,
                deleted: !!config.brick.deleted,
            };
        },
        apps: new WorkApps({
            discover: (id) => ai.appToolsOf(id),
            gate: ai.gate,
            approvals,
            room: (id, owner) => bridge.roomToSpeakIn(id, owner),
            // Only the separate approval handler may execute an authorized action.
            call: async () => {
                throw new Error('Direct App execution is unavailable');
            },
        }),
        describeEnd,
        say: (from, owner, text, txn, extra) => bridge.speakInDirectChat(from, owner, text, txn, extra),
        fault: (reason) => {
            console.warn('[BrickWork] Job fault', reason);
            Sentry.captureMessage('Brick work fault', { level: 'warning', tags: { area: 'brick-work', reason } });
        },
    });
    return { client, runner };
}
