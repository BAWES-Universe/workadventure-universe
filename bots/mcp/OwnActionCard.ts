/**
 * The card one of the Brick's own actions waits on when it was asked out loud and can't be undone (the voice rule of 24 Dec 2026):
 * forgetting, taking payments on a page, running an Instant App, cancelling a task, carrying on a computer job. These have no card
 * when typed. It is an ordinary approval card (`ToolApprovals`): Orbit keeps the arguments shown, one tap or spoken yes wins, and
 * the game runs it (ai/OwnActions.ts) from exactly those arguments. Typed requests never come here.
 */
import type { AskLine, CardWords } from './ApprovalCard';
import type { ToolServerEntry } from './MCPConnector';
import type { GateDecision } from './ToolGate';

/** The server these actions are saved under. It is ours and no App can be it. */
export const OWN_ACTION_SERVER = 'universe-own';
export const OWN_ACTION_FINGERPRINT = 'universe-own-action-v1';
const PREFIX = 'universe_own_';

export type OwnKind = 'forget' | 'payment' | 'instant' | 'cancelTask' | 'job';

export const ownToolName = (kind: OwnKind): string => `${PREFIX}${kind}`;
export const isOwnAction = (toolName: string, serverId: string | null | undefined): boolean => serverId === OWN_ACTION_SERVER && toolName.startsWith(PREFIX);

/** What is saved with the card: what the person sees, what is said, and what runs. */
export interface OwnArgs {
    kind: OwnKind;
    /** The Brick's own tool that was called, and the input it runs with. */
    tool: string;
    input: Record<string, unknown>;
    /** Their number in the direct chat, to find what the Brick remembers of them. Checked against who they are. */
    playerId: number;
    title: string;
    lines: AskLine[];
    approve: string;
    /** The question in each language; null where it can't be said from these facts. */
    say: { en: string | null; ar: string | null };
}

export function ownArgsOf(value: unknown): OwnArgs | null {
    const row = value as Partial<OwnArgs> | null | undefined;
    if (!row || typeof row !== 'object' || typeof row.tool !== 'string' || typeof row.title !== 'string' || typeof row.approve !== 'string') return null;
    if (!row.input || typeof row.input !== 'object' || !Array.isArray(row.lines) || typeof row.playerId !== 'number' || !row.say) return null;
    return ['forget', 'payment', 'instant', 'cancelTask', 'job'].includes(row.kind as string) ? (row as OwnArgs) : null;
}

export function ownCardWords(args: unknown): CardWords | null {
    const own = ownArgsOf(args);
    return own ? { title: own.title, lines: own.lines, buttons: { approve: own.approve, decline: 'Not now' }, unfolded: true } : null;
}

export function ownEntry(botId: string, toolName: string): ToolServerEntry | null {
    return toolName.startsWith(PREFIX) ? { botId, serverId: OWN_ACTION_SERVER, serverUrl: '', authType: 'none', fingerprint: OWN_ACTION_FINGERPRINT } : null;
}

/** Always asked, never covered by "allow more". */
export function ownVerdict(): Extract<GateDecision, { kind: 'ask' }> {
    return { kind: 'ask', heading: 'deletesOrSends', notReviewed: false, policyRevision: 1, fingerprint: OWN_ACTION_FINGERPRINT };
}
