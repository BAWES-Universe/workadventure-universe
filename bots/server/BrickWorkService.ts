/** Composition for the DM service. Supply the approved end-message formatter
 * and use the same shutdown hook as BrickRunner in server/index.ts.
 * Never resolve credentials a second time for attribution. */
import type { AIService } from '../ai/AIService';
import type { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import type { TaskAppsDeps } from './BrickTaskApps';
import type { DmReplyService } from './DmReplyService';
import { instructionsFor } from './DmReplyService';
import { WorkApps } from './BrickWorkApps';
import { WorkClient } from './BrickWorkClient';
import { describeWorkEnd } from './BrickWorkMessages';
import { BrickWorkRunner, type WorkDeps } from './BrickWorkRunner';
import * as Sentry from '@sentry/node';

export function createBrickWorkService(
    adminApiUrl: string,
    ai: Pick<AIService, 'runBrickTask' | 'appToolsOf' | 'gate' | 'runApprovedTool'>,
    dm: Pick<DmReplyService, 'getBotConfig' | 'keepSaid' | 'watchForgets'>,
    bridge: Pick<MatrixDmBridge, 'roomToSpeakIn' | 'speakInDirectChat' | 'onChatCleared'>,
    approvals: TaskAppsDeps['approvals'],
    describeEnd: WorkDeps['describeEnd'] = describeWorkEnd
) {
    const client = new WorkClient(adminApiUrl, () => process.env.BOT_SERVICE_TOKEN);
    let unavailableAt = 0;
    const runner = new BrickWorkRunner({
        api: client,
        // Orbit checks a work job's usage when it records the route, so who pays is not asked for separately here
        task: (input) => ai.runBrickTask({ ...input, permit: (_paidBy, route) => input.permit(route) }),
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
            // Only the separate approval handler may execute an authorized action. WorkApps lets nothing but a ready-made App's own lookups through here.
            call: async (brickId, entry, toolName, args, ownerId, use) => {
                const config = await dm.getBotConfig(brickId).catch(() => null);
                return ai.runApprovedTool(brickId, entry, toolName, args, ownerId, config?.toolTimeoutSeconds, use);
            },
        }),
        describeEnd,
        say: (from, owner, text, txn, extra) => bridge.speakInDirectChat(from, owner, text, txn, extra),
        keep: (from, owner, userId, text, line) => dm.keepSaid(from, owner, userId, text, line),
        forgets: (from, userId) => dm.watchForgets(from, userId),
        fault: (reason) => {
            // Orbit out of reach is met on every poll until it is back: once every ten minutes is enough to see it
            if (reason === 'unavailable') {
                if (Date.now() - unavailableAt < 10 * 60_000) return;
                unavailableAt = Date.now();
            }
            console.warn('[BrickWork] Job fault', reason);
            Sentry.captureMessage('Brick work fault', { level: 'warning', tags: { area: 'brick-work', reason } });
        },
    });
    bridge.onChatCleared((botId, roomId) => void runner.cleared(botId, roomId));
    return { client, runner };
}
