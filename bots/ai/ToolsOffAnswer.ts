/**
 * A call with no tools (the retry after a round that said nothing, the answer at the step limit) must never ask for a tool and must never
 * show a tool call or a page as words (16 Dec, Imagine [Music]: the retry was told to "pass the media in make_artifact", had no such
 * tool, and typed the call and a whole page into the chat).
 *
 * Two parts: the closing line such a call is given (no tool names, no media notice, plainly "tools are off"), and the check of what it
 * answers. The answer is held until it is whole and checked: a written tool call or a whole page is never said; what the person reads
 * instead is decided by the caller (the fixed words of the artifact and file cut-off, never new wording).
 */
import { ARTIFACT_TOOL_NAMES } from './ArtifactTools';
import { MAKE_FILE_TOOL } from './MakeFileTool';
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

/** The tools whose names are only ours: a line that starts with one and opens an object or a list is a written call. */
const OWN_TOOLS = new Set<string>([...ARTIFACT_TOOL_NAMES, MAKE_FILE_TOOL]);

/**
 * A tool call written as text in the shapes models fall back to: a tag that starts a line and opens straight into its call (`<tool_call>{`,
 * `<function_calls><invoke`). A sentence that mentions a tag ("models sometimes emit <tool_call> tags", "- <tool_call> is the tag") is an
 * ordinary answer. A call tag anywhere in a line is a written call only when its closing tag follows with a call inside (`CALL_TAG_OPEN`).
 */
const CALL_TAG = /(?:^|\n)[ \t]*<\s*(?:tool_call|tool_calls|function_call|function_calls|invoke|use_mcp_tool)\b[^<>]*>\s*[{[<]|[｜|]\s*DSML\s*[｜|]/i;
/** The first call tag opened anywhere: only its own closing tag after it makes it a call. */
const CALL_TAG_OPEN = /<\s*(tool_call|tool_calls|function_call|function_calls|invoke|use_mcp_tool)\b[^<>]*>/i;
/** Keys only a written call has. */
const CALL_JSON_KEYS = /"(?:tool_calls|tool_call|tool_use|function_call|tool_name|toolName)"\s*:/i;
/** A call that names a tool (`"name": "x"`) and its arguments. */
const NAME_VALUE = /"(?:name|tool|function)"\s*:\s*"([^"]+)"/gi;
const ARGUMENTS_KEY = /"(?:arguments|parameters|input|args)"\s*:/i;

/** Past this many characters an opened style or script block is a page's worth, not a snippet. */
const LARGE_BLOCK = 300;
/** A page starts a line: the words "the <body> element" or "wrap it in <html>" in a sentence do not. */
const PAGE_START = /(?:^|\n)[ \t]*(?:<!doctype\s+html|<html[\s>]|<body[\s>])/i;
/** A document that starts after a line of introduction ("Here is your page: <!DOCTYPE html><html>"): its start tag is followed by the next part of a document. */
const PAGE_MID = /<!doctype\s+html[^<>]*>\s*<(?:html|head|body)\b|<html[^<>]*>\s*<(?:head|body)\b/i;
/** `[^<>]` so an opened tag that never closes cannot make every attempt run to the end of the text (a 1 MB answer took 42 s). */
const BLOCK_START = /<(style|script)\b[^<>]*>/gi;
/** What a page has around its style or script and a CSS or script example does not: markup that lays out content. */
const PAGE_MARKUP = /<(?:div|section|main|header|nav|footer|article|aside|h[1-6]|p|button|form|table|ul|ol|canvas|img)\b/i;

/**
 * A tool's name written as the start of a line and followed by its arguments: `make_artifact: {...}`, `make_artifact({...})`. Our own tools
 * are named only by us, so an opening brace or bracket is enough. Another App's tool name can be an ordinary word (`fetch`, `search`, `list`):
 * only a JSON object with a quoted key counts (`search: {"query": ...}`), never `fetch({ method: ...` or `list: [1, 2, 3]`.
 */
function namedCall(text: string, toolNames: readonly string[]): string | undefined {
    for (const name of toolNames) {
        if (!name) continue;
        const opens = OWN_TOOLS.has(name) ? '[{\\[]' : '\\{\\s*"';
        if (new RegExp(`(?:^|\\n)[ \\t>*\\-\`]*${escapeRegExp(name)}[ \\t\`*]*[:(][ \\t\\n]*${opens}`).test(text)) return name;
    }
    return undefined;
}

/** The first line that opens a JSON object or list, with the fence a model may put round a call. Linear: one match, anchored at a line start. */
const JSON_LINE_START = /(?:^|\n)[ \t]*(?:```[a-z]*[ \t]*\n[ \t]*)?[[{]/i;
/** What may come before a written call: one short line of introduction ("Here you go:"), never a paragraph of answer. */
const INTRO_MAX = 200;

/**
 * A JSON object (or a list of them) that is a call: its own keys, or a known tool's name with arguments. It starts the reply, or follows one
 * short line of introduction ("Here you go:"); a long answer that happens to hold a JSON example further down is an ordinary answer.
 */
function jsonCall(text: string, toolNames: readonly string[]): boolean {
    const found = JSON_LINE_START.exec(text);
    if (!found) return false;
    const intro = text.slice(0, found.index);
    if (intro.length > INTRO_MAX || /\n[ \t]*\n/.test(intro.trim())) return false;
    const start = text.slice(found.index);
    // A known tool's name as a quoted value: a call to a tool this bot has. A JSON example of some other API's reply (an answer that
    // explains `tool_calls`) names no tool of ours and is an answer.
    const namesTool = (): boolean => {
        for (const name of toolNames) if (name && start.includes(`"${name}"`)) return true;
        return false;
    };
    if (CALL_JSON_KEYS.test(start)) return namesTool();
    if (!ARGUMENTS_KEY.test(start)) return false;
    for (const match of start.matchAll(NAME_VALUE)) if (toolNames.includes(match[1])) return true;
    return false;
}

/** A call tag anywhere in a line, with its closing tag after it and a call inside: `Sure! <tool_call>{...}</tool_call>`. */
function closedCallTag(text: string, toolNames: readonly string[]): boolean {
    const open = CALL_TAG_OPEN.exec(text);
    if (!open) return false;
    const after = text.slice(open.index + open[0].length);
    const close = after.search(new RegExp(`<\\/\\s*${open[1]}\\s*>`, 'i'));
    if (close === -1) return false;
    const body = after.slice(0, close);
    return body.includes('{') || /<\s*(?:invoke|parameter)\b/i.test(body) || toolNames.some((name) => !!name && body.includes(name));
}

/** A whole page: a document start at the start of a line, or a style or script block that runs on past a snippet in a page's markup. */
function wholePage(text: string): boolean {
    if (PAGE_START.test(text) || PAGE_MID.test(text)) return true;
    if (!PAGE_MARKUP.test(text)) return false;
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
    if (CALL_TAG.test(text) || closedCallTag(text, toolNames) || jsonCall(text, toolNames)) {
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
