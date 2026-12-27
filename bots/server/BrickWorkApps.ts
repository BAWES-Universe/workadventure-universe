import { TaskApps, type TaskAppsDeps, type TaskAppsSession } from './BrickTaskApps';
import { TASK_ALWAYS_ASK } from '../mcp/ToolApprovals';
import { isBatchTool } from '../mcp/AppActions';
import { isJoinedLookup } from '../mcp/AppLookups';
import type { GateDecision } from '../mcp/ToolGate';
import type { WorkRun } from './BrickWorkClient';

// Text passed by another Brick is not an owner grant. Offer only steps which
// already require the owner's OK for this exact call. This job has no trusted
// pre-authorized App arguments. Files are checked separately by the runner.
export const needsCard = (v: GateDecision): boolean =>
    (v.kind === 'ask' && !v.notReviewed) || (v.kind === 'run' && !!v.heading && TASK_ALWAYS_ASK.includes(v.heading));

/**
 * How the model finds a ready-made App's actions, with their inputs: the link's own search and schema lookups, which change nothing, and its
 * batch tool, which is only offered here (it runs nothing until a call brings actions, and those are judged one by one).
 */
const findsActions = (name: string, args: unknown, v: GateDecision): boolean =>
    v.kind === 'run' && ((isJoinedLookup(name) && v.heading === 'looksUp') || (isBatchTool(name) && args === undefined && !v.heading));

export class WorkApps {
    constructor(private readonly deps: TaskAppsDeps) {}

    async open(run: WorkRun, permit: () => Promise<boolean>): Promise<TaskAppsSession | null> {
        if (run.effects.length || run.fromId === run.toId || !(await permit())) return null;
        const { gate, approvals } = this.deps;
        const apps = new TaskApps({
            discover: async (botId) => {
                const found = await this.deps.discover(botId);
                // The job's own controls cannot be shadowed by App tools.
                const tools = found.tools.filter(({ function: fn }) =>
                    !['brick_work_ask', 'brick_work_list', 'brick_work_stop', 'read_work_file', 'answer_work'].includes(fn.name));
                return { tools, servers: found.servers };
            },
            gate: {
                appPolicy: gate.appPolicy?.bind(gate),
                decide: async (call) => {
                    const decision = await gate.decide(call);
                    if (decision.kind === 'refuse' || needsCard(decision) || findsActions(call.toolName, call.args, decision)) return decision;
                    return { kind: 'refuse', why: 'no_permission', line: 'That step has no permission on this card.' };
                },
            },
            // The origin room is pinned. Never create, join or notify the second Brick's DM.
            room: async () => {
                const room = await this.deps.room(run.fromId, run.matrixUserId);
                if ('reason' in room) return room;
                if (room.roomId !== run.roomId) return { ok: false, reason: 'not_allowed' };
                return room;
            },
            approvals: {
                propose: async (input) => {
                    if (input.botId !== run.toId || input.person.uuid !== run.userId || input.roomId !== run.roomId || !(await permit())) {
                        return { kind: 'failed', result: { error: 'This step is no longer allowed.' } };
                    }
                    return approvals.propose({
                        ...input,
                        botId: run.fromId,
                        task: { itemId: run.id, work: { toId: run.toId, claim: run.claim } },
                    });
                },
            },
            // Execution belongs only to a claimed approval checked by Orbit. The one direct call is a ready-made App's own lookup.
            call: async (brickId, entry, toolName, args, ownerId, use) => {
                if (brickId !== run.toId || !entry.readyMade || !isJoinedLookup(toolName) || !(await permit())) {
                    throw new Error('No direct App calls from a work card');
                }
                return this.deps.call(brickId, entry, toolName, args, ownerId, use);
            },
        });
        return apps.open({ runId: run.id, itemId: run.id, brickId: run.toId, userId: run.userId, matrixUserId: run.matrixUserId });
    }
}
