/**
 * Change workflow files (consensus 9 Dec 2026): before the gate decides on a GitHub change that can touch a workflow (Commit files, Make a
 * branch, Merge a pull request), it asks Orbit, which reads what the change would do (only reads, runs and counts nothing). Orbit answers
 * whether the card must also ask about changing a workflow, or why nothing may run (Off, a key for one repository, or Universe couldn't be
 * sure), so the person gets ONE card with one added line, never two. Orbit checks again when the call runs, and runs it only with a card
 * that asked (the claimed card's attempt is the call's id).
 */
import axios from 'axios';

/** Where Orbit puts its answer in the check's result (lib/github/link.ts WORKFLOW_CHECK_META_KEY). */
export const WORKFLOW_CHECK_META = 'universe/github_workflows';

/** Universe's own GitHub tools that can change what a branch holds. Only a ready-made App link is ever asked (Orbit refuses any other). */
export const WORKFLOW_TOOLS: ReadonlySet<string> = new Set(['github_write_files', 'github_create_branch', 'github_merge_pull_request']);

/** The line the ask card adds (the agreed words). */
export const WORKFLOW_CARD_LINE = "This changes a GitHub Actions workflow. It can run with this repository's secrets.";

/** The line a card adds when Orbit could not finish the check (the call checks again before it runs; it asks again if the change touches a workflow, unless the owner set Change workflow files to run right away). */
export const WORKFLOW_UNCHECKED_LINE =
    "Universe couldn't finish checking whether this changes a GitHub Actions workflow. If it does, Universe checks again before it goes ahead.";

/** What the card shows when its tap finds the change touches a workflow that the card did not ask about: nothing was done. */
export const WORKFLOW_NOT_ASKED_LINE =
    "This changes a GitHub Actions workflow, which this card didn't ask about, so nothing was changed. Ask again to see the whole question.";

export interface WorkflowCheck {
    /** The card must also ask about changing a workflow; its tap is that OK too. */
    ask: boolean;
    /** Nothing may run: the words the person is told. */
    stop?: string;
    /**
     * Orbit could not finish the check (its sign-in is due for renewal or needs Reconnect, or GitHub could not be read just now). Only ever true, and
     * only with `ask: false`. Missing (an older Orbit, or a finished check) is the normal path: the check is taken as done.
     */
    unchecked?: true;
}

/** Orbit's answer, or null when it is not one. */
export function readWorkflowCheck(value: unknown): WorkflowCheck | null {
    if (!value || typeof value !== 'object') return null;
    const found = value as { ask?: unknown; stop?: unknown; unchecked?: unknown };
    if (typeof found.ask !== 'boolean') return null;
    if (found.stop !== undefined && (typeof found.stop !== 'string' || !found.stop.trim() || found.stop.length > 500)) return null;
    // Said only as true and only with `ask: false` (and no stop): anything else is a finished check
    const unchecked = found.unchecked === true && !found.ask && found.stop === undefined;
    return { ask: found.ask, ...(typeof found.stop === 'string' ? { stop: found.stop } : {}), ...(unchecked ? { unchecked: true as const } : {}) };
}

const TIMEOUT_MS = 20_000;

/**
 * Asks Orbit about one call, as the person the call would run for: their own key when signed in, otherwise no one (never "the owner": a
 * guest is checked exactly as their call would be). `not_github` when the server is not Universe's own GitHub (Orbit takes the check only
 * there, so a person's own server that names a tool like one of GitHub's is judged as before); `not_allowed` when Orbit lets this person
 * not use the App at all (the call itself is refused by Orbit the same way, so the gate's answer stands); null when Orbit could not say
 * (the gate then lets nothing through). Never throws.
 */
export async function checkGitHubWorkflows(
    orbit: { adminApiUrl: string; serviceToken: string } | null,
    call: { botId: string; serverId: string; requesterKey?: string | null; toolName: string; args: unknown }
): Promise<WorkflowCheck | 'not_github' | 'not_allowed' | null> {
    if (!orbit?.adminApiUrl || !orbit.serviceToken) return null;
    if (!call.args || typeof call.args !== 'object' || Array.isArray(call.args)) return null;
    try {
        const response = await axios.post(
            `${orbit.adminApiUrl.replace(/\/+$/, '')}/api/ready-made/link`,
            {
                botId: call.botId,
                serverId: call.serverId,
                ...(call.requesterKey ? { requesterKey: call.requesterKey } : {}),
                message: { jsonrpc: '2.0', id: 'workflow-check', method: 'tools/call', params: { name: call.toolName, arguments: call.args } },
                check: true,
            },
            {
                headers: { Authorization: `Bearer ${orbit.serviceToken}`, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
                timeout: TIMEOUT_MS,
                maxRedirects: 0,
                validateStatus: () => true,
            }
        );
        const data = response.data as { status?: unknown; body?: unknown; code?: unknown } | undefined;
        if (response.status === 400 && data?.code === 'refused') return 'not_github';
        if (response.status === 403 && (data as { allowed?: unknown } | undefined)?.allowed === false) return 'not_allowed';
        if (response.status !== 200 || typeof data?.body !== 'string') return null;
        const rpc = JSON.parse(data.body) as { result?: { _meta?: Record<string, unknown> } };
        return readWorkflowCheck(rpc.result?._meta?.[WORKFLOW_CHECK_META]);
    } catch {
        return null;
    }
}
