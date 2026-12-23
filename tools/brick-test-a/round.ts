/**
 * The unscored round: tasks 1 and 2 on the one test computer, for the Brick with hands and for Hermes directly.
 *   npx tsx round.ts <hands|hermes> <task-input-dir> <out-dir>
 * The AI is reached only with the test computer's own token, so that computer's budget is the hard limit. The token is never printed.
 */
import { createCipheriv, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Brick, Sent } from "./hands/brick";
import { Agent37Computer, getFile, putFile, quote, sha256 } from "./hands/computer";
import { Record_ } from "./hands/record";

// The build DeepSeek serves today under the name the live Bricks ask for (api-docs.deepseek.com/quick_start/pricing, 22 Dec 2026)
const MODEL = "deepseek/deepseek-v4.1-flash-1214";
const KEY = process.env.AGENT37_API_KEY!;
const MINUTES_PER_TASK = 40;
export const TASKS = [
    { id: "task-1", text: "Analyse this song and build me a rave page from it.", song: "a" },
    { id: "task-2", text: "This is the right song. Rebuild the page with a new look.", song: "b" },
];

const account = async (path: string) => (await fetch(`https://api.agent37.com${path}`, { headers: { Authorization: `Bearer ${KEY}` } })).json() as Promise<any>;

async function main(way: string, inputs: string, out: string) {
    const test = JSON.parse(readFileSync(process.env.TEST_COMPUTER_FILE!, "utf8")) as { id: string; url: string };
    const computer = new Agent37Computer(test.id, KEY);
    mkdirSync(out, { recursive: true });
    const record = new Record_(join(out, "record.jsonl"));
    const token = (await computer.exec('printf %s "$AGENT37_MANAGED_TOKEN"')).stdout.trim();
    if (!token) throw new Error("the test computer has no AI token");
    await computer.exec("universe-up", { timeoutMs: 120_000 });
    const money = async () => ({ wallet_usd: (await account("/v1/billing")).balance_usd, budget: await account(`/v1/instances/${test.id}/budget`) });
    record.add("money_before", await money());

    const keep = (name: string, sent: Sent[]) => {
        const dir = join(out, name);
        mkdirSync(dir, { recursive: true });
        for (const message of sent) for (const file of message.files) writeFileSync(join(dir, file.name), file.bytes);
        writeFileSync(join(dir, "chat.json"), JSON.stringify(sent.map((s) => ({ at: s.at, text: s.text, files: s.files.map((f) => ({ name: f.name, sha256: f.sha256 })) })), null, 2));
    };

    if (way === "hands") {
        // The browser tool's script, put on the fresh computer before the clock starts (the product would have it in the computer's image)
        await putFile(computer, `${computer.home}/.trial/browser.mjs`, readFileSync(join(__dirname, "hands/browser.mjs")));
        process.env.ENCRYPTION_KEY = randomBytes(32).toString("hex");
        const iv = randomBytes(16);
        const cipher = createCipheriv("aes-256-gcm", Buffer.from(process.env.ENCRYPTION_KEY, "hex"), iv);
        const data = Buffer.concat([cipher.update(token), cipher.final()]).toString("hex");
        const brick = new Brick({
            computer,
            record,
            config: { providerId: "test", name: "test", type: "openai", enabled: true, endpoint: "https://api.agent37.com/llm/v1", apiKeyEncrypted: `${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${data}`, model: MODEL, temperature: 0.3, maxTokens: 32000, supportsStreaming: true, supportsVision: true, settings: { timeout: 600_000 } },
        });
        for (const task of TASKS) {
            const from = brick.sent.length;
            const started = Date.now();
            record.add("task", { id: task.id });
            brick.say(task.text, [{ name: "my-track.mp3", bytes: readFileSync(join(inputs, task.song, "my-track.mp3")) }]);
            const limit = setTimeout(() => brick.stop(), MINUTES_PER_TASK * 60_000);
            await brick.idle();
            clearTimeout(limit);
            record.add("task_done", { id: task.id, seconds: (Date.now() - started) / 1000, ...(await money()) });
            keep(task.id, brick.sent.slice(from));
        }
    } else if (way === "hermes") {
        // Hermes talks to this computer's own model address, which passes each call to the AI service with this computer's token
        const setup = await computer.exec(
            `mkdir -p ~/.universe && printf '%s' ${quote(JSON.stringify({ url: "https://api.agent37.com/llm", token }))} > ~/.universe/relay.json && chmod 600 ~/.universe/relay.json && sed -i ${quote(`s#default: universe-ai#default: ${MODEL}#`)} ~/.hermes/config.yaml && grep -c ${quote(MODEL)} ~/.hermes/config.yaml`
        );
        if (setup.stdout.trim() !== "1") throw new Error(`could not point Hermes at the model: ${setup.stderr}`);
        const restarted = await fetch(`https://api.agent37.com/v1/instances/${test.id}/restart`, { method: "POST", headers: { Authorization: `Bearer ${KEY}` } });
        record.add("restart", { status: restarted.status });
        await new Promise((r) => setTimeout(r, 20_000));
        for (let i = 0; i < 40 && (await computer.exec("universe-up", { timeoutMs: 120_000 }).catch(() => null))?.stdout.includes("ready=1") !== true; i++) await new Promise((r) => setTimeout(r, 5000));
        // A restart gives the computer a new token: the model address reads it from this file on every call
        const fresh = (await computer.exec('printf %s "$AGENT37_MANAGED_TOKEN"')).stdout.trim();
        await computer.exec(`printf '%s' ${quote(JSON.stringify({ url: "https://api.agent37.com/llm", token: fresh }))} > ~/.universe/relay.json`);
        let session: string | undefined;
        for (const task of TASKS) {
            const bytes = readFileSync(join(inputs, task.song, "my-track.mp3"));
            const path = `${computer.home}/inbox/${task.id}/my-track.mp3`;
            if ((await putFile(computer, path, bytes)) !== sha256(bytes)) throw new Error("copy did not match");
            const started = Date.now();
            const input = `${task.text}\n\n(Attached: my-track.mp3, saved on your computer at ${path}. Put the files you want me to have in ~/Outputs.)`;
            record.add("task", { id: task.id, input });
            const response = await fetch(`${test.url}/v1/responses`, {
                method: "POST",
                headers: { "X-Agent37-Key": KEY, "content-type": "application/json" },
                body: JSON.stringify({ input, stream: true, ...(session ? { session_id: session } : {}) }),
                signal: AbortSignal.timeout(MINUTES_PER_TASK * 60_000),
            });
            if (!response.ok || !response.body) throw new Error(`Hermes turn refused: ${response.status} ${(await response.text()).slice(0, 200)}`);
            let text = "";
            let buffer = "";
            for await (const piece of response.body as unknown as AsyncIterable<Uint8Array>) {
                buffer += Buffer.from(piece).toString("utf8");
                const lines = buffer.split("\n");
                buffer = lines.pop()!;
                for (const line of lines) {
                    if (!line.startsWith("data:")) continue;
                    let event: any;
                    try {
                        event = JSON.parse(line.slice(5));
                    } catch {
                        continue;
                    }
                    session ??= event.session_id ?? event.response?.session_id;
                    if (typeof event.delta === "string" && String(event.type).includes("text")) text += event.delta;
                    else record.add("hermes_event", { event });
                }
            }
            const made = await computer.exec(`cd ~/Outputs && find . -type f -newermt @${Math.floor(started / 1000)} -size -20M`);
            const files: Sent["files"] = [];
            for (const name of made.stdout.split("\n").filter(Boolean)) {
                const got = await getFile(computer, `${computer.home}/Outputs/${name.slice(2)}`);
                files.push({ name: name.slice(2).replace(/\//g, "_"), bytes: got, sha256: sha256(got) });
            }
            record.add("task_done", { id: task.id, seconds: (Date.now() - started) / 1000, text, ...(await money()) });
            keep(task.id, [{ at: Date.now(), text, files }]);
        }
    } else throw new Error("way must be hands or hermes");
    record.add("money_after", await money());
}

void main(process.argv[2], process.argv[3], process.argv[4]).catch((error) => {
    console.error(error.message);
    process.exit(1);
});
