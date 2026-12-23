/** Everything that happens, in full, one line each. Secrets are never passed in. */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export class Record_ {
    readonly entries: Array<Record<string, unknown>> = [];

    constructor(private readonly file: string) {
        mkdirSync(dirname(file), { recursive: true });
    }

    add(kind: string, data: Record<string, unknown>): number {
        const entry = { n: this.entries.length + 1, at: new Date().toISOString(), kind, ...data };
        this.entries.push(entry);
        appendFileSync(this.file, JSON.stringify(entry) + "\n");
        return entry.n;
    }
}
