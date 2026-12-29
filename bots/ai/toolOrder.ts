/**
 * Tool order for bot requests.
 *
 * Tool definitions come before the system prompt in the request, so they are
 * part of the prefix a provider caches (issue #1333). Reordering, adding or
 * rewording one tool misses the cache from the first byte. MCP tools arrive in
 * whatever order the servers answer, so sort them.
 */

/** A copy of the tools sorted by function name, so the order is the same on every call. */
export function sortToolsByName<T extends { function: { name: string } }>(tools: T[]): T[] {
    return [...tools].sort((a, b) => (a.function.name < b.function.name ? -1 : a.function.name > b.function.name ? 1 : 0));
}

type Definition = { function: { name: string } };
type Source = {
    serverId: string;
    connectionId?: string;
    policyRevision?: number;
    authRevision?: string;
    fingerprint?: string;
    sharedJob?: { inputs: string[] };
    lookOnly?: string;
    readTools?: string[];
};

/**
 * Keep the App definitions stable for one conversation and audience. A server listing a new tool unprompted does
 * not change the prefix. A changed account, policy, audience, tool fingerprint or removal must take effect immediately.
 * The live routing table, permissions and credentials are never cached here. Memory eviction drops the snapshot.
 */
export class ConversationAppTools {
    private readonly snapshots = new WeakMap<object, { audience: string; grants: string; tools: Definition[]; bindings: Map<string, string> }>();

    stable<T extends Definition>(conversation: object, audience: string, offered: T[], sources: ReadonlyMap<string, Source>): T[] {
        const ordered = sortToolsByName(offered);
        const grants = new Set<string>();
        const bindings = new Map<string, string>();
        for (const tool of ordered) {
            const source = sources.get(tool.function.name);
            if (!source) continue;
            const grant = JSON.stringify([source.serverId, source.connectionId, source.authRevision, source.policyRevision, source.lookOnly, source.readTools]);
            grants.add(grant);
            bindings.set(tool.function.name, JSON.stringify([grant, source.fingerprint, source.sharedJob?.inputs]));
        }
        const key = JSON.stringify([...grants].sort());
        const old = this.snapshots.get(conversation);
        if (old && old.audience === audience && old.grants === key &&
            old.tools.every(tool => bindings.has(tool.function.name) && bindings.get(tool.function.name) === old.bindings.get(tool.function.name))) {
            return structuredClone(old.tools) as T[];
        }
        this.snapshots.set(conversation, { audience, grants: key, tools: structuredClone(ordered), bindings });
        return ordered;
    }
}
