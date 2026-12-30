/** The bot service's card protocol. A refusal is final for this claim. A
 * transport failure is not a refusal. Leave recovery to Orbit's lease. */
import axios from 'axios';
import { ORBIT_ACTION_TIMEOUT_MS } from '../mcp/OrbitActions';
import { canSendSessionTo } from './AdminApiService';

export type WorkRoute = { provider: string; account: string; model: string; source: 'universe-ai' | 'provider' | 'own-key' };
export type WorkFile = { id: string; name: string; text: string };
type Origin = { fromId: string; userId: string; roomId: string };
type Proof = { id: string; claim: string; toId: string };
export type WorkRun = Origin &
    Proof & {
        matrixUserId: string;
        attempt: number;
        /** This run's place among the tries allowed. `attempt` goes on counting after an approved App step; this starts again. */
        tries?: number;
        ask: string;
        files: WorkFile[];
        effects: string[];
    };
export type WorkNotice = {
    id: string;
    claim: string;
    fromId: string;
    matrixUserId: string;
    roomId: string;
    status: 'answered' | 'ended' | 'stopped';
    /** The owner's own id, the helper's name and the request: what the end line is worded from and kept under. */
    userId: string;
    toName: string;
    ask: string;
    answer: string | null;
    reason: string | null;
    effects: string[];
    /** The person was forgotten since they asked: said in the chat, not kept in memory. */
    forgotten?: boolean;
};
export type EndReason = 'second_hop' | 'scope' | 'no_answer' | 'provider_down' | 'access' | 'dead_run';
export type WorkCommand =
    | (Origin & { op: 'ask'; eventId: string; toName: string; ask: string; files: WorkFile[]; route: WorkRoute })
    | (Origin & { op: 'list' })
    | (Origin & { op: 'stop'; id: string })
    | { op: 'cleared'; fromId: string; roomId: string }
    | { op: 'claim' }
    | (Proof & { op: 'check'; action: 'model' | 'answer' | 'file' | 'app'; fileId?: string; route?: WorkRoute })
    | (Proof & { op: 'finish'; route: WorkRoute; answer: string })
    | (Proof & { op: 'end'; reason: EndReason })
    | (Proof & { op: 'retry' })
    | { op: 'deliver'; id: string; claim: string }
    | { op: 'delivered'; id: string; claim: string; eventId: string };
export type WorkReply =
    | { ok: false }
    | { ok: true }
    | { ok: true; id: string; status: string }
    | { ok: true; status: string }
    | { ok: true; cards: { id: string; toName: string; ask: string; status: string }[] }
    | { ok: true; run: WorkRun | null; notice: WorkNotice | null }
    | { ok: true; notice: WorkNotice };

const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function addressed(v: Record<string, unknown>) {
    return (
        text(v.id) &&
        text(v.claim) &&
        text(v.fromId) &&
        text(v.matrixUserId) &&
        /^@\S+:.+$/.test(v.matrixUserId) &&
        text(v.roomId) &&
        /^!\S+:.+$/.test(v.roomId) &&
        Array.isArray(v.effects) &&
        v.effects.every(text)
    );
}
function run(v: unknown) {
    return (
        record(v) &&
        addressed(v) &&
        text(v.toId) &&
        v.toId !== v.fromId &&
        text(v.userId) &&
        text(v.ask) &&
        Number.isSafeInteger(v.attempt) &&
        Number(v.attempt) > 0 &&
        (v.tries === undefined || (Number.isSafeInteger(v.tries) && Number(v.tries) > 0)) &&
        Array.isArray(v.files) &&
        v.files.every((f) => record(f) && text(f.id) && text(f.name) && typeof f.text === 'string') &&
        new Set(v.files.map((f) => f.id)).size === v.files.length
    );
}
function notice(v: unknown) {
    return (
        record(v) &&
        addressed(v) &&
        text(v.userId) &&
        text(v.toName) &&
        text(v.ask) &&
        (v.forgotten === undefined || typeof v.forgotten === 'boolean') &&
        (v.status === 'answered' ? text(v.answer) : (v.status === 'ended' || v.status === 'stopped') && v.answer === null)
    );
}
function valid(input: WorkCommand, data: unknown): data is WorkReply {
    if (!record(data) || data.ok !== true) return false;
    switch (input.op) {
        case 'claim':
            return (data.run === null || run(data.run)) && (data.notice === null || notice(data.notice));
        case 'deliver':
            return notice(data.notice) && record(data.notice) && data.notice.id === input.id && data.notice.claim === input.claim;
        case 'ask':
            return text(data.id) && text(data.status);
        case 'stop':
            return text(data.status);
        case 'list':
            return Array.isArray(data.cards) && data.cards.every((c) => record(c) && text(c.id) && text(c.ask) && text(c.toName) && text(c.status));
        default:
            return true;
    }
}

/** The service token goes only over https, or plain http to a local or private host outside production. */
function mayCarryToken(base: string): boolean {
    try {
        return canSendSessionTo(new URL(base));
    } catch {
        return false;
    }
}

export class WorkClient {
    constructor(private readonly base: string, private readonly token: () => string | undefined) {}

    async command(input: WorkCommand): Promise<WorkReply> {
        const token = this.token();
        if (!token || !mayCarryToken(this.base)) throw new Error('Work card service unavailable');
        try {
            const response = await axios.post<unknown>(this.base.replace(/\/$/, '') + '/api/bricks/work-cards', input, {
                headers: { Authorization: 'Bearer ' + token, 'Cache-Control': 'no-store' },
                timeout: ORBIT_ACTION_TIMEOUT_MS,
                maxRedirects: 0,
                validateStatus: (status) => status === 200 || status === 409,
            });
            if (response.status === 409) return { ok: false };
            if (response.status === 200 && valid(input, response.data)) return response.data;
        } catch {
            // Do not surface request bodies, tokens, or Axios diagnostics to chat or logs.
        }
        throw new Error('Work card service unavailable');
    }
}
