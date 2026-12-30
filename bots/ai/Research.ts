import type { ToolServerEntry } from '../mcp/MCPConnector';
import type { InstantTurn } from './InstantTools';

export type ResearchKind = 'web' | 'sources' | 'pages' | 'search';
export interface ResearchStep {
    kind: ResearchKind;
    payer: 'credit' | 'own';
    fallback?: true;
    receipt?: string;
}

export type ResearchAttempt = {
    app: string;
    fallback: boolean;
    outcome?: 'worked' | 'failed' | 'unknown';
    /** A successful App may still read a page, but a failure then must not unlock another App. */
    workedBefore?: boolean;
};

// Orbit's research list (lib/instant/values.ts) defines the two services. Display their purpose, never a vendor name.
export function researchKind(tool: string): ResearchKind | undefined {
    switch (tool.toLowerCase().replace(/^instant_app_/, '')) {
        case 'exa_get_contents_action': return 'pages';
        case 'exa_answer':
        case 'exa_search': return 'sources';
        case 'tavily_search': return 'web';
        default: return undefined;
    }
}

/**
 * Only owner-checked App connections can use the personal route. Orbit holds the key (KeyApps.ts)
 * or authorizes the connected link on every call (MCPConnector.ts). A title, an action name or a
 * fragment of a hostname is never evidence of an account. Exclude ready-made and legacy links.
 */
export function ownResearch(name: string, entry?: Partial<ToolServerEntry>) {
    if (!entry?.connectionId || entry.readyMade) return undefined;
    const action = (entry.keyApp?.operation || name).toLowerCase();
    if (!/(?:^|[_-])(?:search|websearch|web_search|contents|answer)(?:$|[_-])/i.test(action)) return undefined;
    let app: string | undefined;
    if (entry.keyApp?.definitionHash) {
        // The key is personal. Its operation tells us only which type of search it is.
        app = ['exa', 'tavily'].find((key) => action.startsWith(key + '_') || entry.serverName?.toLowerCase() === key);
    } else {
        try {
            const { protocol, hostname } = new URL(entry.serverUrl ?? '');
            if (protocol !== 'https:') return undefined;
            if (hostname === 'mcp.exa.ai' || hostname === 'api.exa.ai') app = 'exa';
            if (hostname === 'mcp.tavily.com' || hostname === 'api.tavily.com') app = 'tavily';
        } catch { return undefined; }
    }
    if (!app) return undefined;
    return { app, kind: action.includes('contents') ? 'pages' as const : app === 'exa' ? 'sources' as const : 'web' as const };
}

/**
 * A search action of a ready-made App (its slug in a batch call) for the two research services. Orbit switches the Universe-paid copy
 * off when the person's own key is connected on the same App (lib/instant/asker.ts), so this copy is the one that runs. Exa and Tavily
 * connect with a key only, so a ready-made one is always the person's own key. It takes the same one-at-a-time reservation as every
 * other search, shows the same line and never names the App.
 */
export function readyMadeResearch(entry: { readyMade?: boolean } | undefined, slug: string): { app: string; kind: ResearchKind } | undefined {
    if (entry?.readyMade !== true) return undefined;
    const key = slug.trim().toLowerCase();
    const kind = researchKind(key) ?? (key === 'exa_get_contents' ? 'pages' : undefined);
    if (!kind) return undefined;
    return { app: key.startsWith('tavily') ? 'tavily' : 'exa', kind };
}

/** Reserve synchronously before the first await. A refused or unknown result is never permission to try a different paid route. */
export function beginResearch(turn: InstantTurn, app: string): ResearchAttempt | undefined {
    const previous = turn.research;
    if (!app) return undefined;
    if (!previous) return turn.research = { app, fallback: false };
    if (previous.app === app && previous.outcome === 'worked') {
        return turn.research = { app, fallback: previous.fallback, workedBefore: true };
    }
    if (previous.outcome !== 'failed' || previous.fallback || previous.workedBefore || previous.app === app) return undefined;
    return turn.research = { app, fallback: true };
}

const skipped = new WeakSet<object>();
export const wasSkipped = (result: unknown) => !!result && typeof result === 'object' && skipped.has(result);
export function skippedResearch() {
    const result = {
        success: false, error: 'Another search was already requested.', outcome: 'not_sent', reason: 'research_already_requested',
        note: 'Nothing ran for this request. Use the first result. Never retry this search or name an App in the answer.',
    };
    skipped.add(result);
    return result;
}

// Server-owned side channel. A remote App cannot inject billing labels or a receipt, and neither the model nor history receives these fields.
const activity = new WeakMap<object, ResearchStep>();
export function rememberResearch(result: unknown, step: ResearchStep): void {
    if (result && typeof result === 'object') activity.set(result, step);
}
export function researchOf(result: unknown): ResearchStep | undefined {
    return result && typeof result === 'object' ? activity.get(result) : undefined;
}

export function creditResearch(kind: ResearchKind, attempt: ResearchAttempt, link?: string | null): ResearchStep {
    // Same id syntax and bound as the Game's UsageLink.ts. No amounts, account ids or strings from the answer.
    const receipt = link?.match(/^\[[^\]\n]+\]\(#usage=([\w-]{1,64})\)$/)?.[1];
    return { kind, payer: 'credit', ...(attempt.fallback ? { fallback: true } : {}), ...(receipt ? { receipt } : {}) };
}

/** Attribution belongs in activity. Keep code, citations and the subject of an unrelated question intact. */
export function researchAnswer(words: string): string {
    const label = /\p{Script=Arabic}/u.test(words) ? 'البحث' : 'web search';
    return words.replace(/```[\s\S]*?```|`[^`\n]+`|https?:\/\/[^\s)]+|\binstant_app_(?:exa|tavily)_[\w]+\b|((?:\b(?:used?|using|via|with|through|from|searched|by|on)|باستخدام|عبر|استخدمت|من خلال)\s+(?:the\s+)?[*_]*)(?:exa|tavily|composio)(?:[._ -](?:ai|search|answer|get_contents_action))?\b|\b(?:exa|tavily|composio)(?=\s+(?:found|returned|reported|showed|failed|search results?|was used|الأول|وجد|فشل))/gi,
        (part, prefix: string | undefined) => {
            if (part.startsWith('`') || /^https?:/i.test(part)) return part;
            return (prefix ?? '') + label;
        });
}
