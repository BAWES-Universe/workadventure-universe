import { looksLikeCommand, PLAIN_STEP } from './redactSecrets';

// Preserve filenames, dates and web addresses. Match a local path also in the
// middle of a sentence, where the step label's executable check would miss it.
export function hasMachinePath(text: string): boolean {
    return /\bfile:\/\/|(?:^|[\s"'`(\[=:])(?:[a-z]:[\\/]|\\\\|(?:~|\.{1,2}|Outputs)?\/)[^\s/]/i.test(text);
}

export function stepForChat(label: string): string {
    return hasMachinePath(label) ? PLAIN_STEP : label;
}

// A missing explanation already has an approved fallback. Preserve the recorded
// outcome and its cause. Never replace a failed step with an active step label.
export function failureForChat(reason: string | null): string | null {
    return reason && looksLikeCommand(reason) ? null : reason;
}
