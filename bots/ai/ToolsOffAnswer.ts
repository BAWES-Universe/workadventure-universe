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
/** A document's doctype or root tag at the start of a line: the words "wrap it in <html>" in a sentence are not one. */
const DOC_LINE = /(?:^|\n)[ \t]*<(!doctype\s+html|html)(?=[\s>])/i;
/** The next part of a document, starting a line or straight after a tag: a how-to that quotes one root line has none. */
const DOC_NEXT = /(?:\n|>)[ \t]*(?:<(?:head|body|meta|title|style)\b|<\/html\b)/i;
const ROOT_NEXT = /(?:\n|>)[ \t]*<html\b/i;
/** A body tag at the start of a line. */
const BODY_LINE = /(?:^|\n)[ \t]*<body(?=[\s>])[^<>]*>/i;
/** Markup that lays out content inside a body: an element written as markup, not named in a sentence. */
const BODY_MARKUP = /(?:^|\n|>)[ \t]*<(?:div|section|main|header|nav|footer|article|aside|h[1-6]|p|button|form|table|ul|ol|canvas|img|style|script)\b/i;
/** Nothing but a code fence comes before. */
const ONLY_FENCE_BEFORE = /^\s*(?:```[\w-]*\s*)?$/;
/** Nothing but the end of the page and its fence comes after. */
const ONLY_END_AFTER = /^<\/body\s*>\s*(?:<\/html\s*>\s*)?(?:```\s*)?$/i;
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
const shortIntro = (intro: string) => intro.length <= INTRO_MAX && !/\n[ \t]*\n/.test(intro.trim());
/** A tool's definition and not a call: its "parameters" is a schema. A call carries values. */
const SCHEMA_PARAMETERS = /"parameters"\s*:\s*\{\s*"type"\s*:\s*"object"/i;

/** Words before a JSON value that introduce it as an example. "Here you go:" is not one. */
const EXAMPLE_INTRO = /\b(?:examples?|for instance|e\.g\.|sample|looks? like|like this|shaped? like|format|structure)\b|مثال|مثلا/i;
/** An explanation of the example's own keys ("the parameters object", `arguments`): an invented result does not talk about them. */
const EXPLAINS_KEYS = /`(?:arguments|parameters|args|tool_calls)`|\b(?:arguments|parameters|args|tool_calls)\s+(?:field|key|object|property|array)\b/i;

/** Where the JSON value that `text` opens with ends, or -1 when it never closes. A brace inside a string counts for nothing. */
function jsonEnd(text: string): number {
    let depth = 0;
    let inString = false;
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (inString) {
            if (char === '\\') i++;
            else if (char === '"') inString = false;
        } else if (char === '"') inString = true;
        else if (char === '{' || char === '[') depth++;
        else if ((char === '}' || char === ']') && --depth === 0) return i + 1;
    }
    return -1;
}

/**
 * A JSON example in a how-to answer, not a call: a tool's definition, or another App's tool (a name that can be an ordinary word, as
 * `search`) with a real explanation after it, where the JSON sits in a code block, is introduced as an example, or has its keys explained.
 * Length alone is not enough: models type a call and then invent its result. Never when more call keys follow. A call to one of our own
 * tools is held however much follows.
 */
function jsonExample(intro: string, start: string): boolean {
    const end = jsonEnd(start);
    if (end === -1) return false;
    const value = start.slice(0, end);
    const rest = start.slice(end);
    const after = rest.replace(/^\s*```/, '').trim();
    if (ARGUMENTS_KEY.test(after) || CALL_JSON_KEYS.test(after)) return false;
    if (SCHEMA_PARAMETERS.test(value)) return true;
    if (after.length <= INTRO_MAX || [...OWN_TOOLS].some((name) => value.includes(`"${name}"`))) return false;
    // An odd number of fences before the value's first bracket: it is inside a code block, which has to close after it
    const fences = `${intro}${value.slice(0, value.search(/[[{]/))}`.split('```').length - 1;
    return (fences % 2 === 1 && rest.includes('```')) || EXAMPLE_INTRO.test(intro) || EXPLAINS_KEYS.test(after);
}

/**
 * A JSON object (or a list of them) that is a call: its own keys, or a known tool's name with arguments. It starts the reply, or follows one
 * short line of introduction ("Here you go:"); a long answer that happens to hold a JSON example further down is an ordinary answer.
 */
function jsonCall(text: string, toolNames: readonly string[]): boolean {
    const found = JSON_LINE_START.exec(text);
    if (!found) return false;
    const intro = text.slice(0, found.index);
    if (!shortIntro(intro)) return false;
    const start = text.slice(found.index);
    if (jsonExample(intro, start)) return false;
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

/** A doctype or root tag that opens the reply, or that the rest of a document follows. */
function documentStart(text: string): boolean {
    const found = DOC_LINE.exec(text);
    if (!found) return false;
    if (ONLY_FENCE_BEFORE.test(text.slice(0, found.index))) return true;
    const after = text.slice(found.index + found[0].length);
    return DOC_NEXT.test(after) || (found[1].startsWith('!') && ROOT_NEXT.test(after));
}

/** A body with content that is long, or that is the answer itself bar a short line of introduction. A body tag quoted in a how-to is not. */
function bodyPage(text: string): boolean {
    const found = BODY_LINE.exec(text);
    if (!found) return false;
    const after = text.slice(found.index + found[0].length);
    const close = after.search(/<\/body\s*>/i);
    const inside = close === -1 ? after : after.slice(0, close);
    if (!BODY_MARKUP.test(inside)) return false;
    if (inside.length >= LARGE_BLOCK) return true;
    return shortIntro(text.slice(0, found.index)) && (close === -1 || ONLY_END_AFTER.test(after.slice(close)));
}

/** A whole page: a document or a body with its content, or a style or script block that runs on past a snippet in a page's markup. */
function wholePage(text: string): boolean {
    if (documentStart(text) || PAGE_MID.test(text) || bodyPage(text)) return true;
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
 * The check of a cut-off reply's continuation, which is a call with no tools too. `before` is what was already said, `more` what the
 * continuation wrote. A call typed in `more` is held, and so is a call or a page that begins across the cut. When `before` already reads
 * as one (a page the person asked for from a call with tools, cut off part-way), the rest of it goes on.
 */
export function heldContinuation(before: string, more: string, toolNames: readonly string[]): HeldToolsOff | undefined {
    const own = heldToolsOff(more, toolNames);
    if (own?.reason === 'written tool call') return own;
    return heldToolsOff(before, toolNames) ? undefined : heldToolsOff(`${before}${more}`, toolNames);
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
