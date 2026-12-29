/** A grant name is never inferred from the tool's name, its description or a provider's hint. */
export interface LookOnly {
    lookOnly?: 'app' | 'universe' | 'off';
    readTools?: string[];
}

/** No marker is supported only for legacy, non-delegated servers. Malformed grants permit nothing. */
export function readGrant(data: { lookOnly?: unknown; readTools?: unknown }, required = false): LookOnly {
    const { lookOnly, readTools } = data;
    if (lookOnly === 'off') return { lookOnly };
    if (lookOnly === undefined && readTools === undefined && !required) return {};
    if ((lookOnly === 'app' || lookOnly === 'universe') && Array.isArray(readTools) &&
        readTools.every(value => typeof value === 'string' && value && value.trim() === value)) {
        return { lookOnly, readTools: [...readTools] };
    }
    return { lookOnly: 'universe', readTools: [] };
}

export function restricted(grant: LookOnly): boolean {
    return grant.lookOnly !== undefined && grant.lookOnly !== 'off';
}

export function listedRead(grant: LookOnly, toolName: string): boolean {
    return restricted(grant) && Array.isArray(grant.readTools) && grant.readTools.includes(toolName);
}
