/**
 * A computer for the loop's tests: a throwaway folder and a real shell, behind the same steps Orbit's door takes. A step id runs
 * once, and asked again it answers how that step stands; a command still running after a short while answers "running"; ending a
 * step kills its whole process group.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { StepRefused, type ComputerStep, type StepAction, type StepComputer } from '../../ai/hands/types';

interface Run {
    done: Promise<void>;
    result: ComputerStep;
    kill: () => void;
}

/** How long a run answers at once before it says "running". */
const FIRST_WAIT_MS = 200;

export class FakeComputer implements StepComputer {
    readonly home = mkdtempSync(resolve(tmpdir(), 'hands-'));
    /** Every step asked for, in order. */
    readonly steps: { id: string; action: StepAction }[] = [];
    private readonly runs = new Map<string, Run>();
    private readonly uploads = new Map<string, Buffer[]>();
    private readonly answers = new Map<string, { action: string; answer: ComputerStep }>();

    path(path: string): string {
        return resolve(this.home, path);
    }

    async step(id: string, action: StepAction): Promise<ComputerStep> {
        const said = JSON.stringify(action);
        const seen = this.answers.get(id);
        if (seen) {
            if (seen.action !== said) throw new StepRefused('reused');
            const run = this.runs.get(id);
            if (run) return { ...run.result };
            if (action.kind !== 'get' && action.kind !== 'check') return seen.answer;
        } else {
            this.steps.push({ id, action });
            this.answers.set(id, { action: said, answer: { state: 'running' } });
        }
        const answer = await this.perform(id, action);
        this.answers.set(id, { action: said, answer });
        return answer;
    }

    /** The mark of the paying button as the page stands, and how often it was really pressed. */
    mark = 'a'.repeat(64);
    paid = 0;

    private async perform(id: string, action: StepAction): Promise<ComputerStep> {
        switch (action.kind) {
            case 'setup':
                return { state: 'done' };
            case 'run':
                return this.run(id, action);
            case 'check': {
                const run = this.runs.get(action.of);
                if (!run) return { state: 'unknown', missing: true };
                await this.wait(run, (action.waitSeconds ?? 30) * 1000);
                return { ...run.result };
            }
            case 'end': {
                this.runs.get(action.of)?.kill();
                await this.runs.get(action.of)?.done;
                return { state: 'done' };
            }
            case 'put': {
                let bytes = Buffer.from(action.data, 'base64');
                if (action.upload !== undefined) {
                    const parts = this.uploads.get(action.upload) ?? [];
                    if (Buffer.concat(parts).length !== action.offset) return { state: 'failed' };
                    parts.push(bytes);
                    this.uploads.set(action.upload, parts);
                    if (action.sha256 === undefined) return { state: 'done', size: Buffer.concat(parts).length };
                    bytes = Buffer.concat(parts);
                    if (createHash('sha256').update(bytes).digest('hex') !== action.sha256) return { state: 'failed' };
                }
                mkdirSync(dirname(this.path(action.path)), { recursive: true });
                writeFileSync(this.path(action.path), bytes);
                return { state: 'done', sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
            }
            case 'get': {
                if (!existsSync(this.path(action.path))) return { state: 'failed', missing: true };
                const bytes = readFileSync(this.path(action.path));
                const from = action.offset ?? 0;
                return { state: 'done', size: bytes.length, data: bytes.subarray(from, from + (action.length ?? bytes.length)).toString('base64') };
            }
            case 'browser':
                // '#pay' is a button that pays: it is held until the click carries the mark of what it showed
                if (action.action === 'click' && action.selector === '#pay') {
                    if (action.approved !== this.mark)
                        return {
                            state: 'done',
                            exitCode: 3,
                            stdout: JSON.stringify({ ask: 'pay', what: 'Pay $5', where: 'https://shop.test/', mark: this.mark }),
                        };
                    this.paid++;
                }
                return { state: 'done', exitCode: 0, stdout: action.action === 'look' ? 'aGVsbG8=' : 'a page', stderr: '' };
        }
    }

    private async wait(run: Run, ms: number): Promise<void> {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([run.done, new Promise((r) => (timer = setTimeout(r, ms)))]);
        clearTimeout(timer);
    }

    private async run(id: string, action: StepAction & { kind: 'run' }): Promise<ComputerStep> {
        const child = spawn('bash', ['-c', action.command], {
            cwd: this.home,
            detached: true,
            env: { PATH: process.env.PATH, HOME: this.home, LANG: 'C.UTF-8' },
        });
        const result: ComputerStep = { state: 'running', stdout: '', stderr: '' };
        let ended = false;
        const kill = () => {
            ended = true;
            try {
                process.kill(-child.pid!, 'SIGKILL');
            } catch {
                // already gone
            }
        };
        const limit = setTimeout(
            () => {
                result.timedOut = true;
                kill();
            },
            (action.timeoutSeconds ?? 120) * 1000,
        );
        child.stdout.on('data', (d) => (result.stdout += String(d)));
        child.stderr.on('data', (d) => (result.stderr += String(d)));
        const done = new Promise<void>((r) =>
            child.on('close', (code) => {
                clearTimeout(limit);
                result.exitCode = code ?? 137;
                result.state = ended && !result.timedOut ? 'cut' : 'done';
                r();
            }),
        );
        const run = { done, result, kill };
        this.runs.set(id, run);
        await this.wait(run, FIRST_WAIT_MS);
        return { ...result };
    }

    /** Ends whatever a test left running. */
    async close(): Promise<void> {
        for (const run of this.runs.values()) run.kill();
        await Promise.all([...this.runs.values()].map((run) => run.done));
    }
}
