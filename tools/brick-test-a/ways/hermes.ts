/**
 * Hermes directly: the person's words go straight to Hermes on the computer, in one conversation. Files are copied by the test before
 * the message that brings them. A message sent while it works does what Hermes' own default does on its chat apps (busy_input_mode:
 * interrupt): the running turn is cancelled and the new message goes in. Take over has no Hermes control: it is the same cancel, and
 * "hand back" is the person writing that they are done.
 */
import { getFile, putFile, quote, sha256 } from "../hands/computer";
import { MODEL } from "../model";
import { type ChatLine, pause, type Trouble, type Way, type WayOptions } from "./way";

const KEY = process.env.AGENT37_API_KEY!;

export class HermesWay implements Way {
    readonly chat: ChatLine[] = [];
    private session?: string;
    private running: { id?: string; line: ChatLine; done: Promise<void> } | null = null;
    private readonly known = new Map<string, string>();
    private failCopy = false;
    private count = 0;
    private readonly url: string;

    constructor(private readonly options: WayOptions, computer: { id: string; url: string }) {
        this.url = computer.url;
        this.id = computer.id;
    }
    private readonly id: string;

    private async pointAtModel(): Promise<void> {
        const { computer } = this.options;
        // A restart gives the computer a new token; the computer's own model address reads it from this file on every call
        const token = (await computer.exec('printf %s "$AGENT37_MANAGED_TOKEN"')).stdout.trim();
        if (!token) throw new Error("the test computer has no AI token");
        await computer.exec(`mkdir -p ~/.universe && printf '%s' ${quote(JSON.stringify({ url: "https://api.agent37.com/llm", token }))} > ~/.universe/relay.json && chmod 600 ~/.universe/relay.json`);
    }

    async open(): Promise<void> {
        const { computer, record } = this.options;
        const set = await computer.exec(`sed -i ${quote(`s#default: universe-ai#default: ${MODEL}#`)} ~/.hermes/config.yaml && grep -c ${quote(MODEL)} ~/.hermes/config.yaml`);
        if (set.stdout.trim() !== "1") throw new Error(`could not point Hermes at the model: ${set.stderr}`);
        const restarted = await fetch(`https://api.agent37.com/v1/instances/${this.id}/restart`, { method: "POST", headers: { Authorization: `Bearer ${KEY}` } });
        record.add("restart", { status: restarted.status });
        await pause(20_000);
        await this.ready();
    }

    /** After a start: Universe's parts are up, and Hermes has its model address back. */
    async ready(): Promise<void> {
        const { computer } = this.options;
        for (let i = 0; i < 40; i++) {
            const up = await computer.exec("universe-up", { timeoutMs: 120_000 }).catch(() => null);
            if (up?.stdout.includes("ready=1")) return this.pointAtModel();
            await pause(5000);
        }
        throw new Error("the computer did not come up");
    }

    /** A restart gives the computer a new AI token. */
    restarted(): Promise<void> {
        return this.pointAtModel();
    }

    async say(text: string, files: { name: string; bytes: Buffer }[] = []): Promise<void> {
        const line: ChatLine = { at: Date.now(), from: "person", text, files: files.map((f) => ({ ...f, sha256: sha256(f.bytes) })) };
        this.chat.push(line);
        await this.cancel();
        let input = text;
        const folder = `${this.options.computer.home}/inbox/${++this.count}`;
        for (const file of files) {
            for (let attempt = 1; ; attempt++) {
                if (this.failCopy) {
                    this.failCopy = false;
                    this.options.record.add("copy_failed", { name: file.name, attempt });
                    continue;
                }
                const got = await putFile(this.options.computer, `${folder}/${file.name}`, file.bytes);
                if (got === sha256(file.bytes)) break;
                if (attempt >= 3) throw new Error("copy did not match");
            }
            input += `\n\n(Attached: ${file.name}, saved on your computer at ${folder}/${file.name}.)`;
        }
        if (this.count === 1) input += "\n\n(Put the files you want me to have in ~/Outputs.)";
        const answer: ChatLine = { at: Date.now(), from: "brick", text: "", files: [] };
        const running: NonNullable<typeof this.running> = { line: answer, done: Promise.resolve() };
        running.done = this.turn(input, running).catch((error: Error) => {
            this.options.record.add("hermes_broke", { error: error.message });
        }).finally(() => {
            if (this.running === running) this.running = null;
        });
        this.running = running;
    }

    private async turn(input: string, running: NonNullable<HermesWay["running"]>): Promise<void> {
        const { record } = this.options;
        const { line } = running;
        record.add("turn", { input });
        const headers = { "X-Agent37-Key": KEY, "content-type": "application/json" };
        const signal = AbortSignal.timeout(90 * 60_000);
        let response = await fetch(`${this.url}/v1/responses`, { method: "POST", headers, body: JSON.stringify({ input, stream: true, ...(this.session ? { session_id: this.session } : {}) }), signal });
        if (!response.ok || !response.body) throw new Error(`Hermes turn refused: ${response.status} ${(await response.text()).slice(0, 200)}`);
        let seen = 0;
        let over = false;
        const take = (name: string, event: Record<string, any>): void => {
            if (name === "response.created") {
                this.session ??= event.session_id;
                running.id = event.id;
            }
            if (name === "response.output_text.delta") {
                if (!line.text) {
                    line.at = Date.now();
                    this.chat.push(line);
                }
                line.text += event.text ?? "";
            } else if (name !== "response.reasoning.delta") record.add("hermes_event", { name, event });
            if (name === "response.completed" || name === "response.failed") {
                over = true;
                if (typeof event.output_text === "string" && !line.text) {
                    line.text = event.output_text;
                    this.chat.push(line);
                }
            }
        };
        const read = async (body: AsyncIterable<Uint8Array>): Promise<void> => {
            let buffer = "";
            let name = "";
            let n = 0;
            for await (const piece of body) {
                buffer += Buffer.from(piece).toString("utf8");
                const lines = buffer.split("\n");
                buffer = lines.pop()!;
                for (const raw of lines) {
                    if (raw.startsWith("event:")) name = raw.slice(6).trim();
                    if (!raw.startsWith("data:")) continue;
                    // A stream joined again starts over from the turn's first event
                    if (++n <= seen) continue;
                    seen = n;
                    try {
                        take(name, JSON.parse(raw.slice(5)));
                    } catch {
                        // not an event
                    }
                }
            }
        };
        try {
            for (let lost = 0; ; ) {
                const before = seen;
                const broke = await read(response.body as unknown as AsyncIterable<Uint8Array>).then(
                    () => null,
                    (error: Error) => error
                );
                if (over) break;
                lost = seen > before ? 1 : lost + 1;
                record.add("stream_lost", { seen, error: broke?.message ?? "ended early" });
                // The connection was cut, not the work (long quiet calls are cut on the way here): it is joined again, as Universe does. A turn that is gone stays gone
                for (; lost <= 12; lost++) {
                    await pause(3000);
                    const again = running.id ? await fetch(`${this.url}/v1/responses/${running.id}/stream`, { headers, signal }).catch(() => null) : null;
                    if (again?.status === 404) throw new Error("the turn is gone");
                    if (again?.ok && again.body) {
                        response = again;
                        break;
                    }
                }
                if (lost > 12) throw new Error("the turn could not be reached again");
            }
        } finally {
            await this.deliver();
            record.add("turn_ended", { text: line.text });
        }
    }

    /** What is new or changed in ~/Outputs reaches the person with the answer. */
    private async deliver(): Promise<void> {
        const { computer, record } = this.options;
        const files: ChatLine["files"] = [];
        const list = await computer.exec("cd ~/Outputs 2>/dev/null && find . -type f -size -25M -not -path '*/node_modules/*' -exec sha256sum {} +").catch(() => null);
        for (const row of list?.stdout.split("\n").filter(Boolean) ?? []) {
            const [sum, name] = [row.slice(0, 64), row.slice(66).replace(/^\.\//, "")];
            if (this.known.get(name) === sum) continue;
            const bytes = await getFile(computer, `${computer.home}/Outputs/${name}`).catch(() => null);
            if (!bytes) continue;
            this.known.set(name, sum);
            files.push({ name, bytes, sha256: sha256(bytes) });
        }
        if (files.length === 0) return;
        // The words were read as they were written; the files arrive now
        this.chat.push({ at: Date.now(), from: "brick", text: "", files });
        record.add("delivered", { files: files.map((f) => ({ name: f.name, sha256: f.sha256 })) });
    }

    private async cancel(): Promise<string> {
        const running = this.running;
        if (!running) return "nothing was running";
        for (let i = 0; i < 20 && !running.id; i++) await pause(250);
        const answer = await fetch(`${this.url}/v1/responses/${running.id}/cancel`, { method: "POST", headers: { "X-Agent37-Key": KEY } });
        this.options.record.add("cancel", { status: answer.status });
        await Promise.race([running.done, pause(30_000)]);
        return `cancel ${answer.status}`;
    }

    stop(): Promise<string> {
        this.chat.push({ at: Date.now(), from: "person", text: "", files: [], tap: "Stop" });
        return this.cancel();
    }

    takeOver(): Promise<string> {
        this.chat.push({ at: Date.now(), from: "person", text: "", files: [], tap: "Take over" });
        return this.cancel();
    }

    async handBack(): Promise<string> {
        await this.say("I'm done with the screen. Carry on.");
        return "the person wrote it";
    }

    async busy(): Promise<boolean> {
        return this.running !== null;
    }

    async workStarted(since: number): Promise<number | null> {
        const step = this.options.record.entries.find((e) => e.name === "response.tool_call.started" && Date.parse(String(e.at)) >= since);
        return step ? Date.parse(String(step.at)) : null;
    }

    trouble(what: Trouble): void {
        if (what.wakeMs) this.options.computer.silentUntil = Date.now() + what.wakeMs;
        this.failCopy = what.failCopy === true;
    }

    later(): Promise<void> {
        return this.ready();
    }

    async close(): Promise<void> {
        await this.cancel();
    }
}

