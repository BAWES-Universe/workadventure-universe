/** The computer behind the hands: a local folder while building, one named Agent37 computer for the test. */
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

export interface CommandResult {
    exitCode: number;
    stdout: string;
    stderr: string;
    stopped?: boolean;
}

export interface Computer {
    readonly home: string;
    exec(command: string, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<CommandResult>;
}

export const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
export const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/** Reads a file off the computer, whole, in pieces: a command's output is cut at 512 KB. */
export async function getFile(computer: Computer, path: string): Promise<Buffer> {
    const parts: Buffer[] = [];
    for (let at = 0; ; at += 360_000) {
        const result = await computer.exec(`test -r ${quote(path)} && tail -c +${at + 1} ${quote(path)} | head -c 360000 | base64 -w0`, { timeoutMs: 120_000 });
        if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `cannot read ${path}`);
        const part = Buffer.from(result.stdout, "base64");
        parts.push(part);
        if (part.length < 360_000) return Buffer.concat(parts);
    }
}

/** Puts bytes on the computer in pieces (a command body is capped at 1 MB) and returns the checksum the computer reads back. */
export async function putFile(computer: Computer, path: string, bytes: Buffer): Promise<string> {
    const data = bytes.toString("base64");
    const part = `${path}.part-${randomUUID().slice(0, 8)}`;
    const made = await computer.exec(`mkdir -p "$(dirname ${quote(path)})" && : > ${quote(part)}`);
    if (made.exitCode !== 0) throw new Error(made.stderr);
    for (let i = 0; i < data.length; i += 600_000) {
        const sent = await computer.exec(`printf %s ${quote(data.slice(i, i + 600_000))} >> ${quote(part)}`, { timeoutMs: 120_000 });
        if (sent.exitCode !== 0) throw new Error(sent.stderr);
    }
    const done = await computer.exec(`base64 -d ${quote(part)} > ${quote(path)} && rm ${quote(part)} && sha256sum ${quote(path)}`, { timeoutMs: 120_000 });
    if (done.exitCode !== 0) throw new Error(done.stderr);
    return done.stdout.split(" ")[0];
}

/** Every command starts its own process group, so Stop ends the command and everything it started. */
export class LocalComputer implements Computer {
    constructor(readonly home: string) {}

    exec(command: string, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<CommandResult> {
        return new Promise((resolve) => {
            const child = spawn("bash", ["-c", command], { cwd: this.home, detached: true, env: { PATH: process.env.PATH, HOME: this.home, LANG: "C.UTF-8" } });
            let stdout = "";
            let stderr = "";
            let stopped = false;
            const kill = () => {
                stopped = true;
                try {
                    process.kill(-child.pid!, "SIGKILL");
                } catch {
                    // already gone
                }
            };
            const timer = setTimeout(kill, options.timeoutMs ?? 120_000);
            options.signal?.addEventListener("abort", kill, { once: true });
            child.stdout.on("data", (d) => (stdout.length < 2_000_000 ? (stdout += d) : undefined));
            child.stderr.on("data", (d) => (stderr.length < 200_000 ? (stderr += d) : undefined));
            child.on("close", (code) => {
                clearTimeout(timer);
                options.signal?.removeEventListener("abort", kill);
                resolve({ exitCode: code ?? -1, stdout, stderr, ...(stopped ? { stopped: true } : {}) });
            });
        });
    }
}

/**
 * One Agent37 computer. The id is fixed when this is made and must be the one written in the test's own file: no other computer
 * on the account can be reached through it.
 */
export class Agent37Computer implements Computer {
    readonly home = "/home/node";
    /** A slow wake, for the test: nothing is answered before this time. */
    silentUntil = 0;

    constructor(
        private readonly id: string,
        private readonly key: string
    ) {
        const own = JSON.parse(readFileSync(process.env.TEST_COMPUTER_FILE ?? "test-computer.json", "utf8")) as { id: string };
        if (own.id !== id) throw new Error(`computer ${id} is not the test computer`);
    }

    private async call(command: string, timeoutMs: number): Promise<CommandResult> {
        while (Date.now() < this.silentUntil) await new Promise((r) => setTimeout(r, 250));
        const response = await fetch(`https://sandbox.agent37.app/v1/instances/${encodeURIComponent(this.id)}/exec`, {
            method: "POST",
            headers: { "X-Agent37-Key": this.key, "content-type": "application/json" },
            body: JSON.stringify({ command }),
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) throw new Error(`computer command failed: ${response.status}`);
        const answer = (await response.json()) as { exit_code?: number; stdout?: string; stderr?: string };
        return { exitCode: answer.exit_code ?? -1, stdout: answer.stdout ?? "", stderr: answer.stderr ?? "" };
    }

    async exec(command: string, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<CommandResult> {
        const timeoutMs = options.timeoutMs ?? 120_000;
        // Nothing to stop: sent as it is (a wrapped command is one argument to a shell, which is capped at 128 KB)
        if (!options.signal) return this.call(command, timeoutMs);
        const mark = `/tmp/cmd-${randomUUID()}`;
        // The command leads its own session and writes down its group, so Stop can end it from a second call
        const wrapped = `setsid -w bash -c 'echo $$ > ${mark}; eval "$0"' ${quote(command)}`;
        let stopped = false;
        const kill = () => {
            stopped = true;
            void this.call(`pkill -KILL -s "$(cat ${mark})"`, 20_000).catch(() => {});
        };
        if (options.signal?.aborted) return { exitCode: -1, stdout: "", stderr: "stopped before it started", stopped: true };
        options.signal?.addEventListener("abort", kill, { once: true });
        const timer = setTimeout(kill, timeoutMs);
        try {
            const result = await this.call(wrapped, timeoutMs + 30_000);
            return { ...result, ...(stopped ? { stopped: true } : {}) };
        } finally {
            clearTimeout(timer);
            options.signal?.removeEventListener("abort", kill);
        }
    }
}
