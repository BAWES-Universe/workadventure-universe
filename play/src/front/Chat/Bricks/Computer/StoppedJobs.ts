/**
 * What the person's Stop stopped, named until they dismiss it (decision 49, approved 23 Dec). The count is kept on this device, so it is
 * still there after a reload. Only a Stop tapped here is named: it is the answer to that tap.
 */
import { get, writable } from "svelte/store";
import type { Readable } from "svelte/store";
import type { TranslationFunctions } from "../../../../i18n/i18n-types";
import { STOPPED_BRICK_JOBS_KEY } from "../../../Connection/StoppedBrickJobsKey";
import type { BrickComputerView } from "./BrickComputer";
import { jobsStopEnds } from "./BrickComputer";

export interface NamedJob {
    id: string;
    title: string;
}

export interface StoppedRecord {
    stopped: NamedJob[];
    /** Jobs the latest Stop named that were still on the computer afterwards. */
    left: NamedJob[];
    /** The jobs the latest Stop named: its count is of these, not of earlier Stops still on screen. */
    asked: string[];
}

const KEY = STOPPED_BRICK_JOBS_KEY;

const jobList = (value: unknown): NamedJob[] =>
    Array.isArray(value) ? value.filter((id): id is string => typeof id === "string").map((id) => ({ id, title: "" })) : [];

function read(): Map<string, StoppedRecord> {
    try {
        const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, Partial<StoppedRecord>>;
        return new Map(
            Object.entries(saved)
                .map(([id, row]) => {
                    const stopped = jobList(row?.stopped);
                    const left = jobList(row?.left);
                    const asked = Array.isArray(row?.asked)
                        ? row.asked.filter((job): job is string => typeof job === "string")
                        : [...stopped, ...left].map((job) => job.id);
                    return [id, { stopped, left, asked }] as const;
                })
                .filter(([, row]) => row.stopped.length > 0)
        );
    } catch {
        return new Map();
    }
}

const records = writable<Map<string, StoppedRecord>>(read());
export const stoppedJobsStore: Readable<Map<string, StoppedRecord>> = { subscribe: records.subscribe };

function save(change: (all: Map<string, StoppedRecord>) => void): void {
    records.update((all) => {
        const next = new Map(all);
        change(next);
        try {
            if (next.size === 0) localStorage.removeItem(KEY);
            else {
                const rows = Array.from(next, ([id, row]) => [
                    id,
                    { asked: row.asked, stopped: row.stopped.map((job) => job.id), left: row.left.map((job) => job.id) },
                ]);
                localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(rows)));
            }
        } catch (error) {
            console.warn("Could not keep what was stopped", error);
        }
        return next;
    });
}

/** The titles of the jobs a Stop named, kept while it may still be checked. */
const titles = new Map<string, string>();

/** Called as a Stop goes out, while the computer still lists the jobs. */
export function rememberStopJobs(view: BrickComputerView | undefined): void {
    for (const job of jobsStopEnds(view)) titles.set(job.id, job.title);
}

/**
 * Records what a Stop of `asked` did: `stopped` are gone by it, the rest of `asked` was not seen to be. A Stop of jobs the
 * last one already named (Stop again, Check again) is that same Stop and is counted with it; any other starts its own count.
 */
export function noteStopped(brickId: string, asked: string[], stopped: string[]): void {
    save((all) => {
        const record = all.get(brickId);
        const again = !!record && asked.every((id) => record.asked.includes(id));
        if (stopped.length === 0) {
            // A new Stop that ended nothing: what an earlier one left behind is no longer this one's to count
            if (record && !again) all.set(brickId, { ...record, left: [] });
            return;
        }
        const kept = [...(record?.stopped ?? []), ...(record?.left ?? [])];
        const named = (id: string): NamedJob => ({
            id,
            title: titles.get(id) ?? kept.find((job) => job.id === id)?.title ?? "",
        });
        const gone = new Set(stopped);
        const allStopped = [...(record?.stopped ?? []).filter((job) => !gone.has(job.id)), ...stopped.map(named)];
        const of = record && again ? record.asked : asked;
        all.set(brickId, {
            stopped: allStopped,
            left: of.filter((id) => !allStopped.some((job) => job.id === id)).map(named),
            asked: of,
        });
    });
}

/** True only when Orbit's answer about a job says the person's Stop ended it: one can also leave by finishing or breaking. */
export function stoppedByPerson(answer: unknown): boolean {
    const job = (answer as { job?: { status?: unknown; endedBy?: unknown } } | null)?.job;
    return job?.status === "stopped" && job.endedBy === "person";
}

export const stoppedHere = (brickId: string, jobId: string): boolean =>
    !!get(records)
        .get(brickId)
        ?.stopped.some((job) => job.id === jobId);

export function dismissStopped(brickId: string): void {
    save((all) => {
        for (const id of all.get(brickId)?.asked ?? []) titles.delete(id);
        all.delete(brickId);
    });
}

/** Signing out drops the saved list. */
export function forgetStoppedJobs(): void {
    titles.clear();
    save((all) => all.clear());
}

/**
 * The one line for a Brick: "partly" while a job that Stop named is still on the computer (the bar says it, with Stop still
 * there), otherwise "stopped", which stays until dismissed. Undefined when there is nothing to name, or the computer was not
 * read yet.
 */
export function stoppedLine(
    texts: TranslationFunctions,
    locale: string,
    record: StoppedRecord | undefined,
    view: BrickComputerView | undefined,
    /** While the screen is shared the line counts the jobs and names none. */
    sharing = false
): { kind: "partly" | "stopped"; line: string } | undefined {
    if (!record || !view) return undefined;
    const words = texts.chat.brickJob;
    const names = (jobs: NamedJob[]) =>
        new Intl.ListFormat(locale, { type: "conjunction" }).format(
            jobs.map((job) => (job.title ? words.quoted({ title: job.title }) : words.untitled()))
        );
    const live = new Set(jobsStopEnds(view).map((job) => job.id));
    const left = record.left.filter((job) => live.has(job.id));
    if (left.length > 0) {
        const stopped = record.stopped.filter((job) => record.asked.includes(job.id)).length;
        // Of everything that Stop named: a job that has since finished by itself still counts
        const counts = { stopped, total: record.asked.length };
        if (sharing || left.some((job) => !job.title)) {
            return {
                kind: "partly",
                line:
                    left.length === 1 ? words.stoppedPartlyUnnamed(counts) : words.stoppedPartlySeveralUnnamed(counts),
            };
        }
        return {
            kind: "partly",
            line:
                left.length === 1
                    ? words.stoppedPartly({ ...counts, names: names(left) })
                    : words.stoppedPartlySeveral({ ...counts, names: names(left) }),
        };
    }
    const count = record.stopped.length;
    if (sharing || record.stopped.some((job) => !job.title)) {
        return {
            kind: "stopped",
            line: count === 1 ? words.stoppedOneUnnamed() : words.stoppedSeveralUnnamed({ count }),
        };
    }
    return {
        kind: "stopped",
        line:
            count === 1
                ? words.stoppedOne({ names: names(record.stopped) })
                : words.stoppedSeveral({ names: names(record.stopped) }),
    };
}
