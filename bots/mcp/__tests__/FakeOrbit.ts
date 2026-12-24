/** Orbit's saved actions, in memory: the same moves, one winner for every tap. */
import { OrbitActionsUnavailable, type SavedAction } from '../OrbitActions';

export class FakeOrbit {
    actions = new Map<string, SavedAction>();
    attempts = new Map<string, string>();
    grants: Array<{ id: string; toolName: string; fixed: Record<string, unknown> }> = [];
    log: string[] = [];
    down = false;
    nextId = 1;
    wait = 10;
    finished: Array<{ id: string; outcome: string }> = [];
    revoked: string[] = [];
    decisionExtra: Record<string, unknown> | undefined;
    extensions = 0;

    private check() {
        if (this.down) throw new OrbitActionsUnavailable('down');
    }
    private put(action: SavedAction, change: Partial<SavedAction>) {
        const next = { ...action, ...change, revision: action.revision + 1 };
        this.actions.set(action.id, next);
        return next;
    }
    allowMore: { allowMoreIdleMinutes?: number; allowMoreMaxMinutes?: number } = {};
    async cardSettings() {
        return { cardWaitMinutes: this.wait, ...this.allowMore };
    }
    async create(_bot: string, input: Record<string, any>) {
        this.check();
        this.log.push('create');
        const action: SavedAction = { id: `act_${this.nextId++}`, botId: 'b1', status: 'waiting', closedReason: null, revision: 1, reviewExpiresAt: '2026-11-04T12:10:00.000Z', connectionRef: input.connectionRef ?? null, ...input } as SavedAction;
        this.actions.set(action.id, action);
        return action;
    }
    async read(_bot: string, id: string) {
        this.check();
        return this.actions.get(id) ?? null;
    }
    async findGrant(_bot: string, input: Record<string, any>) {
        this.check();
        const hit = this.grants.find((g) => g.toolName === input.toolName && Object.entries(g.fixed).every(([k, v]) => input.arguments[k] === v));
        return hit ? { grantId: hit.id, scope: { fixed: hit.fixed, varies: [] } } : null;
    }
    async decide(_bot: string, id: string, input: { actorKey: string; revision: number; decision: string; idleMinutes?: number; absoluteMinutes?: number }) {
        this.check();
        const action = this.actions.get(id)!;
        this.decisionExtra = { idleMinutes: input.idleMinutes, absoluteMinutes: input.absoluteMinutes };
        if (action.requesterKey !== input.actorKey) throw new OrbitActionsUnavailable('not requester');
        if (action.status !== 'waiting' || action.revision !== input.revision) return { outcome: 'already_decided' as const, action };
        const next = input.decision === 'decline' ? this.put(action, { status: 'closed', closedReason: 'declined' }) : this.put(action, { status: 'approved' });
        let grantId: string | null = null;
        if (input.decision === 'approveAndRemember') {
            grantId = `grant_${this.grants.length + 1}`;
            this.grants.push({ id: grantId, toolName: action.toolName, fixed: (action.rememberScope?.fixed as Record<string, unknown>) ?? {} });
        }
        return { outcome: 'decided' as const, action: next, grantId };
    }
    async cancel(_bot: string, id: string, input: { actorKey: string; revision: number }) {
        this.check();
        const action = this.actions.get(id)!;
        if (action.status !== 'waiting' || action.revision !== input.revision) return { outcome: 'already_decided' as const, action };
        return { outcome: 'changed' as const, action: this.put(action, { status: 'closed', closedReason: 'cancelled' }) };
    }
    async extend(_bot: string, id: string, input: { revision: number }) {
        this.check();
        const action = this.actions.get(id)!;
        if (this.extensions >= 10) return { outcome: 'no_more_time' as const };
        if (action.status !== 'waiting' || action.revision !== input.revision) return { outcome: 'already_decided' as const, action };
        this.extensions++;
        return { outcome: 'changed' as const, action: this.put(action, { reviewExpiresAt: '2026-11-04T12:20:00.000Z' }) };
    }
    async claim(_bot: string, id: string) {
        this.check();
        const action = this.actions.get(id)!;
        if (action.status !== 'approved') return { claimed: false as const, reason: action.status, action };
        this.attempts.set(id, `att_${id}`);
        return { claimed: true as const, action: this.put(action, { status: 'running' }), attemptId: `att_${id}` };
    }
    async finish(_bot: string, id: string, input: { attemptId: string; outcome: string }) {
        this.check();
        this.finished.push({ id, outcome: input.outcome });
        const action = this.actions.get(id)!;
        const status = input.outcome === 'succeeded' ? 'done' : input.outcome === 'failed' ? 'failed' : input.outcome === 'uncertain' ? 'couldntConfirm' : 'approved';
        return this.put(action, { status: status as SavedAction['status'] });
    }
    async supersede(_bot: string, input: { requesterKey: string; conversationKey: string }) {
        this.check();
        const closed: string[] = [];
        for (const action of this.actions.values()) {
            if (action.requesterKey === input.requesterKey && action.conversationKey === input.conversationKey && action.status === 'waiting') {
                this.put(action, { status: 'closed', closedReason: 'superseded' });
                closed.push(action.id);
            }
        }
        return closed;
    }
    touched = 0;
    async touchGrants() {
        this.touched++;
    }
    async revokeGrants(_bot: string, input: { reason: string }) {
        this.revoked.push(input.reason);
        this.grants = [];
    }
}
