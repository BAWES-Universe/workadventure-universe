import { baseLanguage } from './kit/signIn.ts';
import type { RecognitionToken } from './recognizer.ts';

/** Calibrate on labelled speech per adapter. With both tests selected, both must agree to drop a line. */
export interface TranscriptRule {
    rejectUnexpectedLanguage?: boolean;
    minConfidence?: number;
}

// Keep language hints soft until the evaluation corpus demonstrates a safe rule for the particular adapter.
export const measuredRules: ReadonlyMap<string, TranscriptRule> = new Map();

export type Rejection = 'non_speech' | 'language' | 'confidence';
export type Transcript = { kind: 'words'; text: string } | { kind: 'empty' } | { kind: 'rejected'; reason: Rejection };

// Explicit sound annotations and punctuation alone. A word inside any other brackets can be genuine speech.
const NON_SPEECH = /^(?:\[(?:noise|silence|music|applause|laughter|inaudible|background noise)\]|[\s\p{P}♪♫])+$/iu;

export function checkTranscript(
    text: string,
    tokens: readonly RecognitionToken[] | undefined,
    expected: readonly string[],
    rule?: TranscriptRule,
): Transcript {
    const words = text.trim();
    if (!words) return { kind: 'empty' };
    if (NON_SPEECH.test(words)) return { kind: 'rejected', reason: 'non_speech' };
    const keep: Transcript = { kind: 'words', text: words };
    if (!rule || !tokens?.length) return keep;
    const spoken = tokens.filter((token) => /[\p{L}\p{N}]/u.test(token.text));
    if (!spoken.length) return keep;

    // A mixed line with even one expected token, or missing evidence, cannot be wholly out of set.
    if (rule.rejectUnexpectedLanguage) {
        const unexpected = spoken.every(({ language }) => {
            const code = language && baseLanguage(language);
            return code && code !== 'und' && !expected.includes(code);
        });
        if (!expected.length || !unexpected) return keep;
        if (rule.minConfidence === undefined) return { kind: 'rejected', reason: 'language' };
    }
    const floor = rule.minConfidence;
    if (floor !== undefined && spoken.every(({ confidence }) => confidence !== undefined && confidence < floor)) {
        return { kind: 'rejected', reason: 'confidence' };
    }
    return keep;
}
