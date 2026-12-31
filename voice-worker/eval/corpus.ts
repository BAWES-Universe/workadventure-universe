import { readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv } from 'ajv';

export const variants = ['current', 'hints', 'strict', 'checked'] as const;
export type Variant = typeof variants[number];
export type Split = 'tune' | 'held-out';
export type Group = 'ar' | 'en' | 'mixed' | 'other';
export const routes = ['baseline', 'fake', 'jev', 'decider', 'decider-flash', 'celeris', 'deepseek', 'in-house'] as const;
export type Route = typeof routes[number];

export interface Label {
    audio: string;
    reference: string;
    languages: string[];
    recipient: 'brick' | 'room' | 'about' | 'phone' | 'reading' | 'noise';
    speaker: string;
    session: string;
    split: Split;
    scenario: string;
    brickName: string;
    people: number;
    askedQuestion: boolean;
    secondsSinceReply: number | null;
    followUpSeconds: number;
    summoned: boolean;
    busy: boolean;
    expected: string[];
    fixed?: string;
}

// An annotation is attached to each hypothesis, not guessed from script. A name in another alphabet
// may be right. "wrong" is a blinded human language judgement against the reference for that clip.
export interface Token { text: string; language?: string; confidence?: number }
export interface Hypothesis { text: string; wrong: boolean; tokens?: Token[] }
export interface Trace {
    previews: Hypothesis[];
    final: Hypothesis;
    pauseMs?: number;
    failure?: boolean;
    decision?: 'send' | 'clear' | 'review' | 'error' | 'timeout';
    // Direct measurements from the replay run: last voiced frame to disposition, and separately
    // whether the Brick actually answered. Missing observations are never imputed as successes.
    answered?: boolean;
    delayMs?: number;
    usage?: { units: number; usdPerUnit: number; source: string }[];
}
export interface Sample extends Label {
    source: { adapter: string; model: string; route: Route; decisionModel: string };
    traces: Partial<Record<Variant, Trace>>;
}
export interface Clip { sample: Sample; pcm: Int16Array }

const str = { type: 'string', minLength: 1 };
const flag = { type: 'boolean' };
const nonnegative = { type: 'number', minimum: 0 };
const lang = { type: 'string', pattern: '^[a-z]{2,3}$' };
const list = (items: object) => ({ type: 'array', items });
function record(properties: Record<string, object>, optional: string[] = []) {
    return { type: 'object', additionalProperties: false, properties, required: Object.keys(properties).filter(k => !optional.includes(k)) };
}
const token = record({ text: str, language: lang, confidence: { ...nonnegative, maximum: 1 } }, ['language', 'confidence']);
const hypothesis = record({ text: { type: 'string' }, wrong: flag, tokens: list(token) }, ['tokens']);
const trace = record({
    pauseMs: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    previews: list(hypothesis), final: hypothesis, failure: flag, answered: flag, delayMs: nonnegative,
    decision: { enum: ['send', 'clear', 'review', 'error', 'timeout'] },
    usage: { ...list(record({ units: nonnegative, usdPerUnit: nonnegative, source: { type: 'string', pattern: '^https://' } })), minItems: 1 },
}, ['pauseMs', 'failure', 'decision', 'answered', 'delayMs', 'usage']);
const valid = new Ajv().compile<Sample>(record({
    audio: str, reference: { type: 'string' }, languages: { ...list(lang), minItems: 1, uniqueItems: true },
    recipient: { enum: ['brick', 'room', 'about', 'phone', 'reading', 'noise'] },
    speaker: str, session: str, split: { enum: ['tune', 'held-out'] }, scenario: str, brickName: str,
    people: { type: 'integer', minimum: 1 }, askedQuestion: flag, secondsSinceReply: { anyOf: [nonnegative, { type: 'null' }] },
    followUpSeconds: { type: 'integer', minimum: 0 }, summoned: flag, busy: flag,
    expected: { ...list(lang), maxItems: 5, uniqueItems: true }, fixed: lang,
    source: record({ adapter: str, model: str, route: { enum: routes }, decisionModel: str }),
    traces: record({ current: trace, hints: trace, strict: trace, checked: trace }, ['strict']),
}, ['fixed']));

export function groupOf({ languages }: Label): Group {
    if (languages.includes('ar') && languages.includes('en')) return 'mixed';
    if (languages.length === 1 && (languages[0] === 'en' || languages[0] === 'ar')) return languages[0];
    return 'other';
}

// Validate the complete assignment before selecting either split. One person appearing in multiple
// sessions and multiple people using one microphone must all stay on one side of the boundary.
export function validate(rows: unknown[]): Sample[] {
    const seen = new Map<string, Split>();
    const splits = new Set<Split>();
    const samples = rows.map(row => {
        if (!valid(row) || !row.speaker.trim() || !row.session.trim() || (row.recipient !== 'noise' && !row.reference.trim())) throw new Error('bad_label');
        for (const id of ['speaker:' + row.speaker.trim(), 'session:' + row.session.trim()]) {
            if (seen.has(id) && seen.get(id) !== row.split) throw new Error('split_overlap');
            seen.set(id, row.split);
        }
        splits.add(row.split);
        return row;
    });
    if (splits.size !== 2) throw new Error('missing_split');
    return samples;
}

const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
function within(parent: string, path: string) {
    const part = relative(parent, path);
    return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
}

export function externalClips(manifest: string, split: Split, source: Sample['source']): Clip[] {
    const file = realpathSync(manifest);
    const folder = dirname(file);
    if (within(root, file)) throw new Error('private_manifest');
    const samples = validate(readFileSync(file, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)));
    const paths = new Set<string>();
    return samples.map(sample => {
        const actual = sample.source;
        if (source.adapter !== actual.adapter || source.model !== actual.model ||
            source.route !== actual.route || source.decisionModel !== actual.decisionModel) throw new Error('source_mismatch');
        const path = realpathSync(resolve(folder, sample.audio));
        if (isAbsolute(sample.audio) || !within(folder, path) || within(root, path) || paths.has(path)) throw new Error('bad_audio_path');
        paths.add(path);
        return { path, sample };
    }).filter(({ sample }) => sample.split === split).map(({ path, sample }) => {
        const bytes = readFileSync(path);
        if (!bytes.length || bytes.length % 2) throw new Error('bad_pcm');
        const pcm = new Int16Array(bytes.length / 2);
        for (let i = 0; i < pcm.length; i++) pcm[i] = bytes.readInt16LE(i * 2);
        return { sample, pcm };
    });
}
