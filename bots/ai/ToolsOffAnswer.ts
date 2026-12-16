/**
 * A call with no tools (the retry after a round that said nothing, the answer at the step limit) must never ask for a tool and must never
 * show a tool call or a page as words (16 Dec, Imagine [Music]: the retry was told to "pass the media in make_artifact", had no such
 * tool, and typed the call and a whole page into the chat).
 *
 * Two parts: the closing line such a call is given (no tool names, no media notice, plainly "tools are off"), and the check of what it
 * answers. The answer is held until it is whole and checked: a written tool call or a whole page is never said; what the person reads
 * instead is decided by the caller (the fixed words of the artifact and file cut-off, never new wording).
 */
import type { AIStreamChunk } from './types';

/** The last line of every call that has no tools. It names no tool: a tool named here is a tool the model tries to type. */
export const TOOLS_OFF_LINE =
    'Tools are off for this answer. Answer in words only: never write a tool call, JSON or page code, and never say you will use something.';

/** A tools-off call's closing: the rules it carries on with (when it has any), then the line above. */
export function toolsOffClosing(rules?: string): string {
    return rules ? `${rules}\n\n${TOOLS_OFF_LINE}` : TOOLS_OFF_LINE;
}

/** Why a tools-off answer was held back. Never the text itself: only this reaches a log. */
export interface HeldToolsOff {
    reason: 'written tool call' | 'whole page';
    /** The tool the text named, when it named one of the tools the bot has. */
    tool?: string;
}

/** What `holdToolsOff` leaves for the caller: the whole answer, and whether it was held. */
export interface ToolsOffOutcome {
    text: string;
    held?: HeldToolsOff;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A tool call written as text in the shapes models fall back to: a tag, or a JSON object that names a call and its arguments. */
const CALL_TAG = /<\s*(?:tool_call|tool_calls|function_call|function_calls|invoke|use_mcp_tool)\b|[｜|]\s*DSML\s*[｜|]/i;
const CALL_JSON_KEYS = /"(?:tool_calls|tool_call|tool_use|function_call|tool_name|toolName)"\s*:|"(?:arguments|parameters|input|args)"\s*:\s*[{"[]/i;
const NAME_KEY = /"(?:name|tool|function)"\s*:\s*"/i;

/** Past this many characters an opened style or script block is a page's worth, not a snippet. */
const LARGE_BLOCK = 300;
const PAGE_START = /<!doctype\s+html|<html[\s>]|<body[\s>]/i;
const BLOCK_START = /<(style|script)\b[^>]*>/gi;

/** The start of a reply without the fence a model may put round a call. */
function unfenced(text: string): string {
    return text.trimStart().replace(/^```[a-z]*\s*\n?/i, '');
}

/** A tool's name written as the start of a line and followed by its arguments: `make_artifact: {...}`, `make_artifact({...})`. */
function namedCall(text: string, toolNames: readonly string[]): string | undefined {
    for (const name of toolNames) {
        if (!name) continue;
        if (new RegExp(`(?:^|\\n)[ \\t>*\\-\`]*${escapeRegExp(name)}[ \\t\`*]*[:(][ \\t\\n]*[{\\[]`).test(text)) return name;
    }
    return undefined;
}

/** A JSON object (or a list of them) at the start of the reply that names a call. */
function jsonCall(text: string): boolean {
    const start = unfenced(text);
    if (!/^[[{]/.test(start)) return false;
    return CALL_JSON_KEYS.test(start) || (NAME_KEY.test(start) && /"(?:arguments|parameters|input|args)"/i.test(start));
}

/** A whole page: a document start, or a style or script block that runs on past a snippet. */
function wholePage(text: string): boolean {
    if (PAGE_START.test(text)) return true;
    for (const match of text.matchAll(BLOCK_START)) {
        const after = text.slice((match.index ?? 0) + match[0].length);
        const close = after.search(new RegExp(`</${match[1]}\\s*>`, 'i'));
        if ((close === -1 ? after.length : close) >= LARGE_BLOCK) return true;
    }
    return false;
}

/**
 * Whether a tools-off answer is a written tool call or a whole page, and the tool it named. `toolNames` are the tools the bot
 * has, plus the ones it can have, so a call to a tool that is not offered this turn is still known.
 */
export function heldToolsOff(text: string, toolNames: readonly string[]): HeldToolsOff | undefined {
    if (!text.trim()) return undefined;
    const named = namedCall(text, toolNames);
    if (named) return { reason: 'written tool call', tool: named };
    if (CALL_TAG.test(text) || jsonCall(text)) {
        const tool = toolNames.find((name) => name && text.includes(name));
        return { reason: 'written tool call', ...(tool ? { tool } : {}) };
    }
    if (wholePage(text)) {
        const tool = toolNames.find((name) => name && text.includes(name));
        return { reason: 'whole page', ...(tool ? { tool } : {}) };
    }
    return undefined;
}

/**
 * A tools-off call's chunks with the words held back until the stream is whole and checked. Everything else (usage, steps, the done chunk)
 * passes on as it comes. A clean answer is then said in one piece just before the done chunk; a held one is never said, and `outcome.held`
 * tells the caller. An answer that stops with an error says what it had so far, as it always did, unless that is held too.
 */
export async function* holdToolsOff(chunks: AsyncIterable<AIStreamChunk>, outcome: ToolsOffOutcome, toolNames: readonly string[]): AsyncGenerator<AIStreamChunk> {
    let flushed = false;
    const flush = function* (): Generator<AIStreamChunk> {
        if (flushed) return;
        flushed = true;
        const held = heldToolsOff(outcome.text, toolNames);
        if (held) outcome.held = held;
        else if (outcome.text) yield { content: outcome.text, done: false };
    };
    try {
        for await (const chunk of chunks) {
            if (chunk.content) outcome.text += chunk.content;
            if (chunk.done) {
                yield* flush();
                yield { ...chunk, content: '' };
                continue;
            }
            // Whatever else the chunk carries (usage, steps) goes on at once without its words
            const { content: _words, ...rest } = chunk;
            if (Object.entries(rest).some(([key, value]) => key !== 'done' && value !== undefined)) yield { ...rest, content: '' } as AIStreamChunk;
        }
    } catch (error) {
        yield* flush();
        throw error;
    }
    yield* flush();
}
