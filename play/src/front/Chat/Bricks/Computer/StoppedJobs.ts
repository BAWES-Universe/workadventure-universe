/**
 * What the person's Stop stopped, named until they dismiss it (decision 49, approved 23 Dec). Kept on this device, so it is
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
    /** Jobs the same Stop named that were still on the computer afterwards. */
    left: NamedJob[];
}

const KEY = STOPPED_BRICK_JOBS_KEY;

const jobList = (value: unknown): NamedJob[] =>
    Array.isArray(value)
        ? value.filter(
              (job): job is NamedJob =>
                  !!job && typeof (job as NamedJob).id === "string" && typeof (job as NamedJob).title === "string"
          )
        : [];

function read(): Map<string, StoppedRecord> {
    try {
        const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, Partial<StoppedRecord>>;
        return new Map(
            Object.entries(saved)
                .map(([id, row]) => [id, { stopped: jobList(row?.stopped), left: jobList(row?.left) }] as const)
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
            else localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(next)));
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

/** Records what a Stop of `asked` did: `stopped` are gone, the rest of `asked` is still on the computer. */
export function noteStopped(brickId: string, asked: string[], stopped: string[]): void {
    if (stopped.length === 0) return;
    const named = (id: string): NamedJob => ({ id, title: titles.get(id) ?? "" });
    const gone = new Set(stopped);
    save((all) => {
        const before = all.get(brickId)?.stopped ?? [];
        all.set(brickId, {
            stopped: [...before.filter((job) => !gone.has(job.id)), ...stopped.map(named)],
            left: asked.filter((id) => !gone.has(id)).map(named),
        });
    });
}

export const stoppedHere = (brickId: string, jobId: string): boolean =>
    !!get(records)
        .get(brickId)
        ?.stopped.some((job) => job.id === jobId);

export function dismissStopped(brickId: string): void {
    save((all) => all.delete(brickId));
}

/** For tests. Signing out drops the saved list itself (LocalUserStore.dropStoppedBrickJobs). */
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
    view: BrickComputerView | undefined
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
        const counts = { stopped: record.stopped.length, total: record.stopped.length + left.length };
        return {
            kind: "partly",
            line:
                left.length === 1
                    ? words.stoppedPartly({ ...counts, names: names(left) })
                    : words.stoppedPartlySeveral({ ...counts, names: names(left) }),
        };
    }
    return {
        kind: "stopped",
        line:
            record.stopped.length === 1
                ? words.stoppedOne({ names: names(record.stopped) })
                : words.stoppedSeveral({ names: names(record.stopped) }),
    };
}
