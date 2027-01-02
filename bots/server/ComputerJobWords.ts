/**
 * What each computer job was told when it was started or seen running, so that "try again" said out loud can be judged by more
 * than the job's title (mcp/TapOnly.ts). Orbit does not give an ended job's words back, so they are kept in this process: a job
 * started before a restart, or by another bot server, is not known, and is then not tried again on a spoken yes.
 */
const MAX_JOBS = 5_000;
const words = new Map<string, string>();

/** `continues`: the job this one carries on. Its words count too, and when they are not known neither are this job's. */
export function noteJobWords(jobId: string, title: string, brief?: string | null, continues?: string): void {
    const before = continues ? words.get(continues) : '';
    if (before === undefined) return;
    const kept = [title, brief ?? '', before].filter(Boolean).join('. ').slice(0, 8_000);
    words.delete(jobId);
    words.set(jobId, kept);
    if (words.size > MAX_JOBS) words.delete(words.keys().next().value as string);
}

/** Undefined when this job's words are not known here. */
export const jobWordsOf = (jobId: string): string | undefined => words.get(jobId);
